import { readEnv } from "../env";
import { createDatabase, type Database } from "./client";

// 개발 서버가 모듈을 다시 읽어도 연결 풀이 늘어나지 않게 전역에 하나만 둔다.
const holder = globalThis as unknown as { __unknotDb?: Database };

export function getDb(): Database {
  holder.__unknotDb ??= createDatabase(readEnv().DATABASE_URL).db;
  return holder.__unknotDb;
}
