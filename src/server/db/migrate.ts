import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./client";

const migrationsFolder = path.resolve(process.cwd(), "drizzle");

export async function runMigrations(connectionString: string) {
  // 마이그레이션은 오래 걸리는 DDL 이 있을 수 있어 쿼리 실행 한계를 두지 않는다.
  const { db, close } = createDatabase(connectionString, { statementTimeoutMs: 0, idleInTransactionTimeoutMs: 0 });
  try {
    await migrate(db, { migrationsFolder });
    // 작업 큐(pg-boss)의 스키마. 앱 계정은 스키마를 만들 권한이 없어서 여기서 준비하고, 큐는 createSchema: false 로 연다.
    // 운영에서는 dbinit 이 앱 계정 소유로 먼저 만들어 두므로 아무 일도 하지 않는다.
    await db.execute(sql`CREATE SCHEMA IF NOT EXISTS pgboss`);
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 필요합니다.");
  runMigrations(url).then(
    () => console.log("마이그레이션을 적용했습니다."),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
