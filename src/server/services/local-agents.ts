import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { active, canStop, identity, reportSchema, specSchema, validateSpec, type AgentView } from "@/lib/agent";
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
export const syncInput = z.strictObject({ deviceId: z.uuid(), info: identity, report: reportSchema.optional(), disconnect: z.boolean().optional() });
const live = ["queued", "running", "stopping"] as const;
const cutoff = (app: App) => new Date(app.now().getTime() - 45_000);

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
  const devices = [];
  for (const { agent } of available) {
    if (await usable(app.db, task.projectId, agent.info.repo)) devices.push({ ...agent.info, id: agent.publicId });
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

// 실행기는 외부 포트를 열지 않고 자신의 토큰으로 한 작업씩 가져간다. 끊긴 실행을 자동 재시도하지 않는다.
export async function syncAgent(app: App, actor: Actor, input: z.infer<typeof syncInput>) {
  const token = actor.token;
  if (!token?.allowMcp || actor.isServiceAccount || !token.scopes.includes("projects:read") || !token.scopes.includes("projects:write")) {
    throw fail("TOKEN_NOT_ALLOWED");
  }
  const { deviceId, info, report } = input;
  if (input.disconnect) {
    await app.db.update(localAgents).set({ seenAt: cutoff(app) }).where(and(eq(localAgents.publicId, deviceId),
      eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, token.id)));
    return { stop: true };
  }
  return app.db.transaction(async (tx) => {
    const now = app.now();
    const [agent] = await tx.insert(localAgents).values({ publicId: deviceId, userId: actor.userId, tokenId: token.id, info, seenAt: now })
      .onConflictDoUpdate({ target: localAgents.publicId, set: { seenAt: now, info },
        setWhere: and(eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, token.id)) }).returning();
    if (!agent) throw fail("ACTION_NOT_ALLOWED");
    await tx.update(agentJobs).set({ state: "failed" }).where(and(eq(agentJobs.agentId, agent.id),
      inArray(agentJobs.state, live), lt(agentJobs.updatedAt, cutoff(app))));
    const [job] = await tx.select().from(agentJobs).where(and(eq(agentJobs.agentId, agent.id), inArray(agentJobs.state, live))).for("update");
    if (!job || (report && report.jobId !== job.publicId)) return { stop: !!report };
    const [task] = await tx.select({ task: tasks }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
      .where(and(eq(tasks.id, job.taskId), projectScope(actor)));
    if (!task || !await usable(tx, task.task.projectId, agent.info.repo) || !await canWriteProject(tx, actor, task.task.projectId)
      || (job.state === "queued" && job.version !== task.task.version)) {
      await tx.update(agentJobs).set({ state: "failed", report: { jobId: job.publicId, log: "작업 버전 또는 저장소 권한이 변경되었습니다." } })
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
