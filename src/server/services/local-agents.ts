import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { active, canStop, identity, OUTDATED_MESSAGE, PROTOCOL_VERSION, reportSchema, specSchema, validateSpec, type AgentView } from "@/lib/agent";
import type { AgentToolView } from "@/lib/services";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { agentJobs, apiTokens, localAgents, projects, tasks } from "../db/schema";
import { fail, invalid } from "../http/errors";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { activeLinks, canWriteProject, usableRepo } from "./development";
import { findTask } from "./projects";
import { projectScope } from "./scope";

export const agentInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start"), deviceId: z.uuid(), expectedVersion: z.number().int().positive(), spec: specSchema, confirm: z.literal(true) }),
  z.strictObject({ kind: z.literal("stop"), jobId: z.uuid() }),
]);
export const syncInput = z.strictObject({
  deviceId: z.uuid(), info: identity, report: reportSchema.optional(), disconnect: z.boolean().optional(),
  // 실행기가 쓰는 형식의 번호. 보내지 않는 실행기는 이 칸을 넣기 전에 빌드한 것이다.
  protocol: z.number().int().positive().optional(),
});
export const live = ["queued", "running", "stopping"] as const;
export const cutoff = (app: App) => new Date(app.now().getTime() - 45_000);

async function usable(db: Db, projectId: number, name: string) {
  const link = (await activeLinks(db, projectId)).find(({ repo }) => repo.fullName.toLowerCase() === name.toLowerCase());
  return !!link && !!await usableRepo(db, link.repo.id);
}

export async function agentView(app: App, actor: Actor, taskId: string): Promise<AgentView> {
  const { task } = await findTask(app.db, actor, taskId);
  const available = await app.db.select({ agent: localAgents }).from(localAgents)
    .innerJoin(apiTokens, eq(apiTokens.id, localAgents.tokenId))
    .where(and(eq(localAgents.userId, actor.userId), gt(localAgents.seenAt, cutoff(app)),
      isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, app.now()))).orderBy(desc(localAgents.seenAt));
  const linked = new Set((await activeLinks(app.db, task.projectId)).map(({ repo }) => repo.fullName.toLowerCase()));
  const devices = [];
  for (const { agent } of available) {
    if (!await usable(app.db, task.projectId, agent.info.repo)) continue;
    const related = agent.info.related?.filter((repo) => linked.has(repo.toLowerCase()));
    devices.push({ ...agent.info, related, id: agent.publicId });
  }
  const rows = await app.db.select({ job: agentJobs, deviceId: localAgents.publicId }).from(agentJobs)
    .innerJoin(localAgents, eq(localAgents.id, agentJobs.agentId))
    .where(and(eq(localAgents.userId, actor.userId), eq(agentJobs.taskId, task.id))).orderBy(desc(agentJobs.id)).limit(12);
  return { devices, jobs: rows.map(({ job, deviceId }) => {
    const expired = active(job.state) && job.updatedAt < cutoff(app);
    return { id: job.publicId, deviceId, taskId, version: job.version, spec: job.spec, createdAt: job.createdAt.toISOString(),
      state: expired ? "failed" : job.state, report: expired ? { jobId: job.publicId, log: "연결이 끊겼습니다. PC의 실행 결과를 확인하세요." } : job.report };
  }) };
}

/** 본인 PC의 실행기와 AI 도구(API 명세 26장). 다른 사람의 PC는 보여 주지 않는다. */
export async function listAgentTools(app: App, actor: Actor): Promise<AgentToolView[]> {
  const rows = await app.db.select({ agent: localAgents }).from(localAgents).innerJoin(apiTokens, eq(apiTokens.id, localAgents.tokenId))
    .where(and(eq(localAgents.userId, actor.userId), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, app.now())))
    .orderBy(desc(localAgents.seenAt)).limit(10);
  return rows.map(({ agent }) => ({ id: agent.publicId, name: agent.info.name, repo: agent.info.repo, online: agent.seenAt > cutoff(app),
    seenAt: agent.seenAt.toISOString(), tools: agent.info.tools }));
}

export async function requestAgent(app: App, actor: Actor, taskId: string, input: z.infer<typeof agentInput>, requestId: string) {
  await app.db.transaction(async (tx) => {
    const { task } = await findTask(tx, actor, taskId);
    if (!await canWriteProject(tx, actor, task.projectId)) throw fail("ACTION_NOT_ALLOWED");
    if (input.kind === "stop") {
      const [row] = await tx.select({ job: agentJobs }).from(agentJobs).innerJoin(localAgents, eq(localAgents.id, agentJobs.agentId))
        .where(and(eq(agentJobs.publicId, input.jobId), eq(agentJobs.taskId, task.id), eq(localAgents.userId, actor.userId))).for("update", { of: agentJobs });
      if (!row || !active(row.job.state) || (row.job.state !== "queued" && !canStop(row.job.spec.action))) throw fail("INVALID_TRANSITION");
      await tx.update(agentJobs).set({ state: row.job.state === "queued" ? "cancelled" : "stopping", updatedAt: app.now() })
        .where(eq(agentJobs.id, row.job.id));
    } else {
      if (task.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
      const [device] = await tx.select({ agent: localAgents }).from(localAgents)
        .innerJoin(apiTokens, eq(apiTokens.id, localAgents.tokenId))
        .where(and(eq(localAgents.publicId, input.deviceId), eq(localAgents.userId, actor.userId),
          gt(localAgents.seenAt, cutoff(app)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, app.now()))).for("update", { of: localAgents });
      if (!device) throw fail("AGENT_OFFLINE");
      const { agent } = device;
      if (!await usable(tx, task.projectId, agent.info.repo)) throw fail("REPOSITORY_NOT_USABLE");
      try { validateSpec(input.spec, agent.info); } catch { throw invalid("spec", "NOT_ALLOWED"); }
      const [created] = await tx.insert(agentJobs).values({ agentId: agent.id, taskId: task.id, version: task.version, spec: input.spec,
        state: "queued", updatedAt: app.now() }).onConflictDoNothing().returning();
      if (!created) throw fail("AGENT_BUSY");
    }
    await audit(tx, { actor, requestId }, { action: "task.agent." + input.kind, targetType: "task", targetId: taskId,
      after: input.kind === "start" ? { device: input.deviceId, action: input.spec.action } : { job: input.jobId } });
  });
  return agentView(app, actor, taskId);
}

/** 에이전트가 쓸 수 있는 개인 토큰인지 확인한다. */
export function agentToken(actor: Actor) {
  const token = actor.token;
  if (!token?.allowMcp || actor.isServiceAccount || !token.scopes.includes("projects:read") || !token.scopes.includes("projects:write")) {
    throw fail("TOKEN_NOT_ALLOWED");
  }
  return token;
}

// 실행기는 외부 포트를 열지 않고 자신의 토큰으로 한 작업씩 가져간다. 끊긴 실행을 자동 재시도하지 않는다.
export async function syncAgent(app: App, actor: Actor, input: z.infer<typeof syncInput>) {
  const token = agentToken(actor);
  const { deviceId, info, report } = input;
  if (input.disconnect) {
    await app.db.update(localAgents).set({ seenAt: cutoff(app) }).where(and(eq(localAgents.publicId, deviceId),
      eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, token.id)));
    return { stop: true };
  }
  // 형식이 다른 실행기는 등록하지 않고 작업도 주지 않는다. 서로 읽지 못하는 요청을 주고받다 멈추는 것보다 다시 빌드하라고 알리는 편이 낫다.
  if (input.protocol !== PROTOCOL_VERSION) return { outdated: true, protocol: PROTOCOL_VERSION, message: OUTDATED_MESSAGE };
  return app.db.transaction(async (tx) => {
    const now = app.now();
    const [agent] = await tx.insert(localAgents).values({ publicId: deviceId, userId: actor.userId, tokenId: token.id, info, seenAt: now })
      .onConflictDoUpdate({ target: localAgents.publicId, set: { seenAt: now, info },
        setWhere: and(eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, token.id)) }).returning();
    if (!agent) throw fail("ACTION_NOT_ALLOWED");
    // 45초 동안 보고가 없던 실행은 실패로 닫는다. 보고의 finish는 비워 둔다(아래에서 PC의 실제 결과를 한 번 받는다).
    await tx.update(agentJobs).set({ state: "failed" }).where(and(eq(agentJobs.agentId, agent.id),
      inArray(agentJobs.state, live), lt(agentJobs.updatedAt, cutoff(app))));
    let job: typeof agentJobs.$inferSelect | undefined;
    if (report) {
      // 보고는 실행 ID로 찾는다. 이 실행기의 실행이 아니면 받지 않는다.
      [job] = await tx.select().from(agentJobs).where(and(eq(agentJobs.publicId, report.jobId), eq(agentJobs.agentId, agent.id))).for("update");
      if (!job) return { stop: true };
      if (!active(job.state)) {
        // 연결이 끊겨 만료된 실행에는 PC가 뒤늦게 보낸 첫 결과만 받는다. 커밋이나 PR 게시처럼 이미 끝난 일의 결과를 잃지 않기 위해서다.
        // 결과가 이미 있는 실행(완료, 중지, 서버가 닫은 실행)에 다시 온 보고는 버린다. 같은 결과를 다시 보내도 처음 것이 남는다.
        if (job.state === "failed" && !job.report?.finish && report.finish) {
          await tx.update(agentJobs).set({ updatedAt: now, state: report.finish,
            report: { ...report, diff: job.spec.includeDiff ? report.diff : undefined } }).where(eq(agentJobs.id, job.id));
        }
        return { stop: true };
      }
    } else {
      [job] = await tx.select().from(agentJobs).where(and(eq(agentJobs.agentId, agent.id), inArray(agentJobs.state, live))).for("update");
      if (!job) return { stop: false };
    }
    const [task] = await tx.select({ task: tasks }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
      .where(and(eq(tasks.id, job.taskId), projectScope(actor)));
    if (!task || !await usable(tx, task.task.projectId, agent.info.repo) || !await canWriteProject(tx, actor, task.task.projectId)
      || (job.state === "queued" && job.version !== task.task.version)) {
      // 서버가 닫은 실행이다. finish를 넣어, 권한을 잃은 뒤에 온 결과로 덮이지 않게 한다.
      await tx.update(agentJobs).set({ state: "failed", updatedAt: now,
        report: { jobId: job.publicId, log: "작업 버전 또는 저장소 권한이 변경되었습니다.", finish: "failed" } })
        .where(eq(agentJobs.id, job.id));
      return { stop: true };
    }
    if (report) {
      if (job.state === "queued") throw fail("INVALID_TRANSITION");
      await tx.update(agentJobs).set({ updatedAt: now, state: report.finish ?? job.state,
        report: { ...report, diff: job.spec.includeDiff ? report.diff : undefined } }).where(eq(agentJobs.id, job.id));
      return { stop: job.state === "stopping" };
    }
    if (job.state !== "queued") return { stop: true };
    await tx.update(agentJobs).set({ state: "running", updatedAt: now }).where(eq(agentJobs.id, job.id));
    return { job: { id: job.publicId, taskId: task.task.publicId, version: job.version, spec: job.spec } };
  });
}
