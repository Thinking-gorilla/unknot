import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = ReturnType<typeof createDatabase>["db"];

export type DatabaseOptions = {
  /** 풀의 연결 수 상한. */
  max?: number;
  /** 빈 연결을 기다리는 한계(ms). 넘으면 요청이 오류로 끝난다(무기한 대기하지 않는다). */
  connectionTimeoutMs?: number;
  /** 쿼리 하나의 실행 한계(ms). 0이면 한계를 두지 않는다(마이그레이션·시드). */
  statementTimeoutMs?: number;
  /** 트랜잭션을 연 채 아무것도 하지 않는 연결을 끊는 한계(ms). 잠금을 쥔 채 멈춘 요청이 다른 요청을 막지 않게 한다. */
  idleInTransactionTimeoutMs?: number;
};

export const DATABASE_DEFAULTS = {
  max: 10,
  connectionTimeoutMs: 10_000,
  statementTimeoutMs: 60_000,
  idleInTransactionTimeoutMs: 120_000,
} as const satisfies Required<DatabaseOptions>;

export function createDatabase(connectionString: string, options: DatabaseOptions = {}) {
  const settings = { ...DATABASE_DEFAULTS, ...options };
  const pool = new Pool({
    connectionString,
    max: settings.max,
    connectionTimeoutMillis: settings.connectionTimeoutMs,
    statement_timeout: settings.statementTimeoutMs,
    idle_in_transaction_session_timeout: settings.idleInTransactionTimeoutMs,
  });
  // 쉬고 있던 연결이 끊기면(DB 재시작, 네트워크 단절) 풀이 error 이벤트를 낸다. 듣는 쪽이 없으면 프로세스가 죽는다.
  // 끊긴 연결은 풀이 버리고 다음 요청 때 새로 맺으므로 기록만 남긴다.
  pool.on("error", (error) => console.error("[db] 유휴 연결 오류", error));
  const db = drizzle(pool, { schema });
  return { db, pool, close: () => pool.end() };
}
