import "dotenv/config";
import { hostname } from "node:os";
import nodemailer from "nodemailer";
import { readEnv } from "@/server/env";
import { logError } from "@/server/http/errors";
import { createGitHub } from "@/server/integrations/github";
import { createTriageModel } from "@/server/integrations/ai";
import { createStorage } from "@/server/integrations/storage";
import type { MailMessage } from "@/server/services/mail";
import { startWorker } from "./runtime";

async function main() {
  const env = readEnv();
  const transport = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null;
  if (!transport && process.env.NODE_ENV === "production") console.warn("[worker] SMTP_URL 이 없어 메일을 보내지 못합니다.");
  const send = async (message: MailMessage) => {
    if (transport) await transport.sendMail({ from: env.MAIL_FROM, ...message });
    // 개발에서는 메일 서버 없이도 링크를 쓸 수 있게 로그에 적는다. 운영에서는 실패로 남겨 재시도하게 한다.
    else if (process.env.NODE_ENV !== "production") console.log(`[worker] 메일(발송 안 함) → ${message.to}\n${message.subject}\n${message.text}`);
    else throw new Error("SMTP_URL 이 필요합니다.");
  };
  const worker = await startWorker({
    connectionString: env.DATABASE_URL,
    buildId: env.BUILD_ID,
    workerId: `${hostname()}:${process.pid}`,
    env,
    mail: { secret: env.AUTH_SECRET, appUrl: env.APP_URL, replyDomain: env.MAIL_INBOUND_DOMAIN ?? null, send },
    storage: env.STORAGE_BUCKET ? createStorage(env) : null,
    github: createGitHub(env),
    ai: createTriageModel(env),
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
  logError("[worker] 시작 실패", error);
  process.exit(1);
});
