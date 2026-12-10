import { timingSafeEqual } from "node:crypto";
import { desc, sql } from "drizzle-orm";
import type { Database } from "./db/client";
import { workerHeartbeats } from "./db/schema";

/** 이 시간 안에 생존 신호가 없으면 워커가 멈춘 것으로 본다. */
export const WORKER_STALE_MS = 30_000;

export type Health = {
  status: "ok" | "degraded";
  buildId: string;
  database: "ok" | "down";
  worker: { state: "ok" | "stale" | "missing"; buildId: string | null; sameBuild: boolean };
};

/** 인증 없이 부른 쪽에는 정상 여부만 준다. 버전과 워커 상태는 공격자에게 쓸모 있는 정보다. */
export function summarizeHealth(health: Health): { status: Health["status"] } {
  return { status: health.status };
}

/** 상세를 볼 수 있는 요청인지. 토큰이 설정돼 있으면 그 값과 같아야 하고, 없으면 운영이 아닐 때만 허용한다. */
export function canSeeHealthDetail(authorization: string | null, token: string | undefined, production: boolean): boolean {
  if (!token) return !production;
  const given = Buffer.from(authorization ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function checkHealth(db: Database, buildId: string, now = new Date()): Promise<Health> {
  const missing = { state: "missing", buildId: null, sameBuild: false } as const;
  try {
    await db.execute(sql`select 1`);
    const [latest] = await db.select().from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt)).limit(1);
    if (!latest) return { status: "degraded", buildId, database: "ok", worker: missing };
    const fresh = now.getTime() - latest.lastSeenAt.getTime() <= WORKER_STALE_MS;
    const sameBuild = latest.buildId === buildId;
    return {
      status: fresh && sameBuild ? "ok" : "degraded",
      buildId,
      database: "ok",
      worker: { state: fresh ? "ok" : "stale", buildId: latest.buildId, sameBuild },
    };
  } catch {
    return { status: "degraded", buildId, database: "down", worker: missing };
  }
}
