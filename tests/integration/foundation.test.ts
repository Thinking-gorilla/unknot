import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "@/server/db/client";
import { customers, organizations, requestForms, ticketCounters, users } from "@/server/db/schema";
import { runSeed, SEED_CUSTOMERS, SEED_USERS } from "@/server/db/seed";
import { canSeeHealthDetail, checkHealth, summarizeHealth, WORKER_STALE_MS } from "@/server/health";
import { readEnv } from "@/server/env";
import { PING_QUEUE, startWorker } from "@/worker/runtime";
import { resetDb } from "../helpers/db";

const url = process.env.TEST_DATABASE_URL!;
const { db, close } = createDatabase(url);

beforeAll(async () => {
  await resetDb(db);
});
afterAll(close);

describe("환경 값", () => {
  it("DATABASE_URL 이 없으면 이름을 알려 주며 실패한다", () => {
    expect(() => readEnv({} as NodeJS.ProcessEnv)).toThrow(/DATABASE_URL/);
  });
});

describe("마이그레이션과 시드", () => {
  it("시드를 두 번 실행해도 조직 1개, 고객사 2개, 역할별 계정이 한 벌이다", async () => {
    expect(await runSeed(url)).toBe(true);
    expect(await runSeed(url)).toBe(false);
    expect(await db.select().from(organizations)).toHaveLength(1);
    expect(await db.select().from(ticketCounters)).toHaveLength(1);
    const rows = await db.select().from(customers);
    expect(rows.map((row) => row.name).sort()).toEqual([...SEED_CUSTOMERS].sort());
    expect(await db.select().from(users)).toHaveLength(SEED_USERS.length);
    expect(await db.select().from(requestForms)).toHaveLength(2);
  });

  it("운영 환경에서는 시드를 거절한다", async () => {
    const before = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = "production";
      await expect(runSeed(url)).rejects.toThrow(/운영/);
    } finally {
      (process.env as Record<string, string>).NODE_ENV = before ?? "test";
    }
  });
});

describe("상태 확인과 워커", () => {
  it("워커가 없으면 degraded · missing 이다", async () => {
    const health = await checkHealth(db, "build-1");
    expect(health).toMatchObject({ status: "degraded", database: "ok", worker: { state: "missing" } });
  });

  it("워커가 뜨면 ok, 큐 작업을 처리하고, 버전이 다르거나 신호가 끊기면 degraded 다", async () => {
    const worker = await startWorker({ connectionString: url, buildId: "build-1", workerId: "test-worker" });
    try {
      expect(await checkHealth(db, "build-1")).toMatchObject({
        status: "ok",
        worker: { state: "ok", buildId: "build-1", sameBuild: true },
      });
      expect(await checkHealth(db, "build-2")).toMatchObject({ status: "degraded", worker: { sameBuild: false } });

      const jobId = await worker.boss.send(PING_QUEUE, {});
      expect(jobId).toBeTruthy();
      let state: string | undefined;
      for (let i = 0; i < 100 && state !== "completed"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        state = (await worker.boss.getJobById(PING_QUEUE, jobId!))?.state;
      }
      expect(state).toBe("completed");

      const later = new Date(Date.now() + WORKER_STALE_MS + 1_000);
      expect(await checkHealth(db, "build-1", later)).toMatchObject({ status: "degraded", worker: { state: "stale" } });
    } finally {
      await worker.stop();
    }
  });
});

describe("상태 확인의 공개 범위", () => {
  const token = "t".repeat(32);

  it("인증 없는 요청에는 정상 여부만 준다", () => {
    const full = { status: "ok", buildId: "b1", database: "ok", worker: { state: "ok", buildId: "b1", sameBuild: true } } as const;
    expect(summarizeHealth(full)).toEqual({ status: "ok" });
  });

  it("토큰이 있으면 그 값과 같을 때만 상세를 준다", () => {
    expect(canSeeHealthDetail(`Bearer ${token}`, token, true)).toBe(true);
    expect(canSeeHealthDetail(`Bearer ${token}x`, token, true)).toBe(false);
    expect(canSeeHealthDetail(null, token, false)).toBe(false);
  });

  it("토큰이 없으면 운영에서는 상세를 주지 않는다", () => {
    expect(canSeeHealthDetail(null, undefined, true)).toBe(false);
    expect(canSeeHealthDetail(null, undefined, false)).toBe(true);
  });

  it("빈 HEALTH_TOKEN은 없는 것으로 본다", () => {
    expect(readEnv({ ...process.env, DATABASE_URL: url, HEALTH_TOKEN: "" }).HEALTH_TOKEN).toBeUndefined();
  });
});
