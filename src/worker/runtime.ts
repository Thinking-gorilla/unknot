import { PgBoss } from "pg-boss";
import { sql } from "drizzle-orm";
import { createDatabase } from "@/server/db/client";
import { workerHeartbeats } from "@/server/db/schema";

export const PING_QUEUE = "system.ping";
export const HEARTBEAT_INTERVAL_MS = 10_000;

export type WorkerOptions = {
  connectionString: string;
  buildId: string;
  workerId: string;
  heartbeatIntervalMs?: number;
};

/**
 * 워커를 시작한다. 외부 연동 작업(GitHub·메일·AI)은 이후 단계에서 큐를 더한다.
 * 지금은 생존 신호와, 큐가 끝까지 동작하는지 확인하는 ping 큐만 있다.
 */
export async function startWorker(options: WorkerOptions) {
  const { db, close } = createDatabase(options.connectionString);
  const boss = new PgBoss(options.connectionString);
  boss.on("error", (error) => console.error("[worker] 큐 오류", error));

  const beat = () =>
    db
      .insert(workerHeartbeats)
      .values({ workerId: options.workerId, buildId: options.buildId })
      .onConflictDoUpdate({
        target: workerHeartbeats.workerId,
        set: { buildId: options.buildId, lastSeenAt: sql`now()` },
      });

  await boss.start();
  await boss.createQueue(PING_QUEUE);
  await boss.work(PING_QUEUE, async () => {
    await beat();
    return { buildId: options.buildId };
  });

  await beat();
  const timer = setInterval(() => {
    beat().catch((error) => console.error("[worker] 생존 신호 실패", error));
  }, options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);

  return {
    boss,
    async stop() {
      clearInterval(timer);
      await boss.stop();
      await close();
    },
  };
}
