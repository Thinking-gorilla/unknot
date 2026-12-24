import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { OUTDATED_MESSAGE, pcAnswer, pcInfo, pcRequest, PROTOCOL_VERSION, type Identity, type PcFolder, type PcInfo, type PcRequestState, type PcSync, type PcView } from "@/lib/agent";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { agentJobs, apiTokens, localAgents, localPcs } from "../db/schema";
import { fail } from "../http/errors";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { agentToken, cutoff, live } from "./local-agents";

/** 로컬 에이전트를 켠 PC와 저장소 폴더(API 명세 30장, 코드·상태 정의서 21.4). */
export const pcInput = z.union([pcRequest, z.strictObject({ kind: z.literal("cancel") })]);
export const pcSyncInput = z.strictObject({
  protocol: z.number().int().positive().optional(), pcId: z.uuid(), info: pcInfo,
  working: z.uuid().optional(), answer: pcAnswer.optional(), disconnect: z.boolean().optional(),
});

const usable = (folder: PcFolder): folder is PcFolder & { repo: string } => !!folder.repo && !folder.error;
const running = (request: PcRequestState | null) => request?.state === "waiting" || request?.state === "running";

/** 폴더 하나를 실행기 정보로 바꾼다. 같은 PC의 다른 폴더는 원인을 찾을 때 함께 읽는다. */
function identityOf(info: PcInfo, folder: PcFolder & { repo: string }): Identity {
  return { name: info.name, repo: folder.repo, path: folder.path, verify: !!folder.verify, qa: info.qa, tools: info.tools,
    related: info.folders.filter(usable).filter((other) => other !== folder).map((other) => other.repo) };
}

export async function myPcs(app: App, actor: Actor): Promise<{ pcs: PcView[] }> {
  const rows = await app.db.select({ pc: localPcs }).from(localPcs).innerJoin(apiTokens, eq(apiTokens.id, localPcs.tokenId))
    .where(and(eq(localPcs.userId, actor.userId), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, app.now())))
    .orderBy(desc(localPcs.seenAt)).limit(10);
  return { pcs: rows.map(({ pc }) => ({
    id: pc.publicId, name: pc.info.name, online: pc.seenAt > cutoff(app), seenAt: pc.seenAt.toISOString(),
    folders: pc.info.folders.map(({ path, repo, error, verify, commands }) => ({ path, repo, error, verify, commands })),
    request: pc.request && { id: pc.request.id, kind: pc.request.request.kind, state: pc.request.state, message: pc.request.message,
      found: pc.request.found, skipped: pc.request.skipped, limited: pc.request.limited },
  })) };
}

export async function requestPc(app: App, actor: Actor, pcId: string, input: z.infer<typeof pcInput>, requestId: string) {
  if (!z.uuid().safeParse(pcId).success) throw fail("RESOURCE_NOT_FOUND");
  return app.db.transaction(async (tx) => {
    const [row] = await tx.select({ pc: localPcs, token: apiTokens }).from(localPcs).innerJoin(apiTokens, eq(apiTokens.id, localPcs.tokenId))
      .where(and(eq(localPcs.publicId, pcId), eq(localPcs.userId, actor.userId))).for("update", { of: localPcs });
    if (!row) throw fail("RESOURCE_NOT_FOUND");
    const { pc, token } = row;
    if (input.kind === "cancel") {
      if (pc.request && running(pc.request)) await tx.update(localPcs).set({ request: { ...pc.request, state: "cancelled" } }).where(eq(localPcs.id, pc.id));
      return { id: pc.request?.id ?? null };
    }
    if (pc.seenAt <= cutoff(app) || token.revokedAt || token.expiresAt <= app.now()) throw fail("AGENT_OFFLINE");
    // 경로와 명령이 이 PC가 내놓은 것인지는 PC가 확인한다. 서버를 믿지 않아도 되게 하기 위해서다.
    const id = crypto.randomUUID();
    await tx.update(localPcs).set({ request: { id, request: input, state: "waiting" } }).where(eq(localPcs.id, pc.id));
    if (input.kind !== "find") {
      await audit(tx, { actor, requestId }, { action: "local_pc." + input.kind, targetType: "user", targetId: actor.userPublicId,
        after: { pc: pcId, folders: input.kind === "add" ? input.items.length : 1 } });
    }
    return { id };
  });
}

async function offline(tx: Db, app: App, actor: Actor, tokenId: number, deviceIds: string[]) {
  if (!deviceIds.length) return;
  await tx.update(localAgents).set({ seenAt: cutoff(app) })
    .where(and(inArray(localAgents.publicId, deviceIds), eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, tokenId)));
}

/** PC 한 대의 연결을 알리고, 웹의 요청과 받아 갈 작업이 있는 폴더를 돌려준다. */
export async function syncPc(app: App, actor: Actor, input: z.infer<typeof pcSyncInput>) {
  const token = agentToken(actor);
  if (input.protocol !== PROTOCOL_VERSION && !input.disconnect) return { outdated: true, protocol: PROTOCOL_VERSION, message: OUTDATED_MESSAGE };
  const { pcId, info, answer } = input;
  return app.db.transaction(async (tx): Promise<PcSync> => {
    const now = app.now();
    const mine = and(eq(localPcs.publicId, pcId), eq(localPcs.userId, actor.userId), eq(localPcs.tokenId, token.id));
    if (input.disconnect) {
      const [closed] = await tx.update(localPcs).set({ seenAt: cutoff(app) }).where(mine).returning();
      if (closed) await offline(tx, app, actor, token.id, closed.info.folders.map(({ deviceId }) => deviceId));
      return { request: null, current: false, ready: [] };
    }
    const [before] = await tx.select().from(localPcs).where(mine).for("update");
    const [pc] = await tx.insert(localPcs).values({ publicId: pcId, userId: actor.userId, tokenId: token.id, info, seenAt: now })
      .onConflictDoUpdate({ target: localPcs.publicId, set: { info, seenAt: now },
        setWhere: and(eq(localPcs.userId, actor.userId), eq(localPcs.tokenId, token.id)) }).returning();
    if (!pc) throw fail("ACTION_NOT_ALLOWED");

    const folders = info.folders.filter(usable);
    const ids = folders.map(({ deviceId }) => deviceId);
    await offline(tx, app, actor, token.id, (before?.info.folders ?? []).map(({ deviceId }) => deviceId).filter((id) => !ids.includes(id)));
    const agents = [];
    for (const folder of folders) {
      const device = identityOf(info, folder);
      const [agent] = await tx.insert(localAgents).values({ publicId: folder.deviceId, userId: actor.userId, tokenId: token.id, info: device, seenAt: now })
        .onConflictDoUpdate({ target: localAgents.publicId, set: { info: device, seenAt: now },
          setWhere: and(eq(localAgents.userId, actor.userId), eq(localAgents.tokenId, token.id)) }).returning();
      if (!agent) throw fail("ACTION_NOT_ALLOWED");
      agents.push(agent);
    }
    const agentIds = agents.map(({ id }) => id);
    let ready: string[] = [];
    if (agentIds.length) {
      // 보고가 끊긴 실행은 닫는다. 남겨 두면 그 폴더가 새 작업을 받지 못한다(syncAgent와 같은 규칙).
      await tx.update(agentJobs).set({ state: "failed" })
        .where(and(inArray(agentJobs.agentId, agentIds), inArray(agentJobs.state, live), lt(agentJobs.updatedAt, cutoff(app))));
      const queued = await tx.select({ id: agentJobs.agentId }).from(agentJobs).where(and(inArray(agentJobs.agentId, agentIds), eq(agentJobs.state, "queued")));
      ready = agents.filter(({ id }) => queued.some((job) => job.id === id)).map(({ publicId }) => publicId);
    }

    let request = pc.request;
    const save = async (next: PcRequestState) => {
      request = next;
      await tx.update(localPcs).set({ request: next }).where(eq(localPcs.id, pc.id));
    };
    if (request && answer?.id === request.id && running(request)) await save({ ...answer, request: request.request });
    else if (request?.state === "running" && input.working !== request.id) {
      await save({ ...request, state: "failed", message: "에이전트가 요청을 끝내지 못했습니다. 다시 시도하세요." });
    }
    if (request?.state === "waiting") {
      await save({ ...request, state: "running" });
      return { request: { id: request.id, request: request.request }, current: false, ready };
    }
    return { request: null, current: !!input.working && request?.state === "running" && request.id === input.working, ready };
  });
}
