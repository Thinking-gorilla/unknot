import { and, inArray, lt, notExists, notInArray, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { agentJobs, localAgents, localPcs } from "../db/schema";

/**
 * 로컬 에이전트 기록 정리(물리 설계 5.2). 워커의 하루 한 번 정리 작업이 부른다.
 * 끊긴 실행은 그 실행기가 다시 연결되기 전까지 조회할 때만 실패로 보였다. 여기서 DB 에 반영하고 오래된 행을 지운다.
 * 통신 규약(local-agents.ts)은 건드리지 않는다.
 */

const LIVE: ("queued" | "running" | "stopping")[] = ["queued", "running", "stopping"];
/** 진행 중인 실행이 이만큼 소식이 없으면 끊긴 것으로 확정한다. 조회 화면의 판정(45초)보다 넉넉하게 잡는다. */
export const AGENT_JOB_STALE_MS = 10 * 60_000;
/** 끝난 실행 기록(로그·코드 비교)과 통신이 끊긴 실행기 행의 보존 기간. */
export const AGENT_RETENTION_DAYS = 30;
const LOST = "연결이 끊겼습니다. PC의 실행 결과를 확인하세요.";

export async function cleanupLocalAgents(db: Database, now = new Date()) {
  const stale = new Date(now.getTime() - AGENT_JOB_STALE_MS);
  const old = new Date(now.getTime() - AGENT_RETENTION_DAYS * 86_400_000);
  // 끊긴 실행을 실패로 확정한다. 남아 있던 보고는 두고, 없으면 끊겼다는 안내를 남긴다.
  const failed = await db
    .update(agentJobs)
    .set({ state: "failed", report: sql`coalesce(${agentJobs.report}, jsonb_build_object('jobId', ${agentJobs.publicId}, 'log', ${LOST}::text))`, updatedAt: now })
    .where(and(inArray(agentJobs.state, LIVE), lt(agentJobs.updatedAt, stale)))
    .returning({ id: agentJobs.id });
  // 보존 기간이 지난 끝난 실행 기록.
  const jobs = await db
    .delete(agentJobs)
    .where(and(notInArray(agentJobs.state, LIVE), lt(agentJobs.updatedAt, old)))
    .returning({ id: agentJobs.id });
  // 보존 기간 동안 통신이 없고 남은 실행 기록도 없는 실행기.
  const agents = await db
    .delete(localAgents)
    .where(and(lt(localAgents.seenAt, old), notExists(db.select({ id: agentJobs.id }).from(agentJobs).where(sql`${agentJobs.agentId} = ${localAgents.id}`))))
    .returning({ id: localAgents.id });
  // 통신이 끊긴 PC. 폴더 목록은 PC에 있어 다시 켜면 되살아난다.
  const pcs = await db.delete(localPcs).where(lt(localPcs.seenAt, old)).returning({ id: localPcs.id });
  return { failed: failed.length, jobs: jobs.length, agents: agents.length, pcs: pcs.length };
}
