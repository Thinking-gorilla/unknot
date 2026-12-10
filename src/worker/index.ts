import "dotenv/config";
import { hostname } from "node:os";
import { readEnv } from "@/server/env";
import { startWorker } from "./runtime";

async function main() {
  const env = readEnv();
  const worker = await startWorker({
    connectionString: env.DATABASE_URL,
    buildId: env.BUILD_ID,
    workerId: `${hostname()}:${process.pid}`,
  });
  console.log(`[worker] 시작 (build ${env.BUILD_ID})`);

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal} 수신, 종료합니다`);
    await worker.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error("[worker] 시작 실패", error);
  process.exit(1);
});
