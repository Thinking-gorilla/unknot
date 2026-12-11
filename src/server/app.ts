import type { Pool } from "pg";
import { createAuth, type Auth } from "./auth/auth";
import type { Database } from "./db/client";
import { getDb, getPool } from "./db";
import { readEnv, type Env } from "./env";
import { createBotCheck, type BotCheck } from "./integrations/bot-check";
import { createGitHub, type GitHub } from "./integrations/github";
import { createTriageModel, type TriageModel } from "./integrations/ai";
import { createQueue, type Queue } from "./integrations/queue";
import { createStorage, type Storage } from "./integrations/storage";

/** 서버 함수가 쓰는 의존성 묶음. 시험은 외부 연동(큐·저장소·봇 방지)만 바꿔 끼운다. */
export type App = {
  db: Database;
  pool: Pool;
  auth: Auth;
  env: Env;
  queue: Queue;
  storage: Storage;
  botCheck: BotCheck;
  /** GitHub App 연동. 서버에 설정이 없으면 null. */
  github: GitHub | null;
  /** AI 분류 추천. 서버에 설정이 없으면 null. */
  ai: TriageModel | null;
  now: () => Date;
};

export function createApp(parts: { db: Database; pool: Pool; env: Env } & Partial<App>): App {
  const { db, pool, env } = parts;
  return {
    db,
    pool,
    env,
    auth: parts.auth ?? createAuth({ pool, secret: env.AUTH_SECRET, appUrl: env.APP_URL }),
    queue: parts.queue ?? createQueue(env.DATABASE_URL),
    storage: parts.storage ?? createStorage(env),
    botCheck: parts.botCheck ?? createBotCheck(env),
    github: parts.github !== undefined ? parts.github : createGitHub(env),
    ai: parts.ai !== undefined ? parts.ai : createTriageModel(env),
    now: parts.now ?? (() => new Date()),
  };
}

const holder = globalThis as unknown as { __unknotApp?: App };

export function getApp(): App {
  holder.__unknotApp ??= createApp({ db: getDb(), pool: getPool(), env: readEnv() });
  return holder.__unknotApp;
}
