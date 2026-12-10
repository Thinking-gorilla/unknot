import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./client";

const migrationsFolder = path.resolve(process.cwd(), "drizzle");

export async function runMigrations(connectionString: string) {
  const { db, close } = createDatabase(connectionString);
  try {
    await migrate(db, { migrationsFolder });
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
