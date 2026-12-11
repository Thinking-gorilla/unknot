import type { Pool } from "pg";
import { readEnv } from "../env";
import { createDatabase, type Database } from "./client";

// 개발 서버가 모듈을 다시 읽어도 연결 풀이 늘어나지 않게 전역에 하나만 둔다.
const holder = globalThis as unknown as { __unknotDb?: ReturnType<typeof createDatabase> };

function instance() {
  holder.__unknotDb ??= createDatabase(readEnv().DATABASE_URL);
  return holder.__unknotDb;
}

export function getDb(): Database {
  return instance().db;
}

/** 인증 라이브러리가 같은 연결 풀을 쓴다. */
export function getPool(): Pool {
  return instance().pool;
}
