import { sql } from "drizzle-orm";
import { createDatabase } from "@/server/db/client";

export const TEST_URL = process.env.TEST_DATABASE_URL!;
export const TEST_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
export const APP_URL = "http://localhost:3000";

export function openTestDb() {
  return createDatabase(TEST_URL);
}

/** public 스키마의 모든 테이블을 비운다. 시험 DB에서만 쓴다. */
export async function resetDb(db: ReturnType<typeof createDatabase>["db"]) {
  const { rows } = await db.execute<{ t: string }>(
    sql`select string_agg(format('%I', tablename), ', ') as t from pg_tables where schemaname = 'public'`,
  );
  await db.execute(sql.raw(`truncate ${rows[0].t} restart identity cascade`));
}
