import type { Pool } from "pg";
import { createAuth, type Auth } from "./auth/auth";
import type { Database } from "./db/client";
import { getDb, getPool } from "./db";
import { readEnv, type Env } from "./env";
import { createBotCheck, type BotCheck } from "./integrations/bot-check";
import type { JiraCredentials } from "./integrations/connections";
import { createGitHub, type GitHub } from "./integrations/github";
import { createTriageModel, type TriageModel } from "./integrations/ai";
import { createOutbound, type Outbound } from "./integrations/outbound";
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
  /** 운영 설정에서 넣은 Jira 연결. 없으면 env 의 JIRA_* 를 쓴다(integrations/connections.ts 가 채운다). */
  jira?: JiraCredentials;
  /** 외부 알림 채널로 보내는 요청. 시험은 기록만 하는 가짜로 바꾼다. */
  outbound: Outbound;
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
    outbound: parts.outbound ?? createOutbound(),
    now: parts.now ?? (() => new Date()),
  };
}

const holder = globalThis as unknown as { __unknotApp?: App };

export function getApp(): App {
  holder.__unknotApp ??= createApp({ db: getDb(), pool: getPool(), env: readEnv() });
  // 개발 서버가 코드를 다시 읽어도 전역 앱은 그대로 남는다. 뒤에 더한 연동이 비어 있으면 채운다.
  holder.__unknotApp.outbound ??= createOutbound();
  return holder.__unknotApp;
}
