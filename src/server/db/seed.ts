import path from "node:path";
import { createDatabase } from "./client";
import { customers, organizations } from "./schema";

export const SEED_ORGANIZATION = "unknot 운영 조직";
export const SEED_CUSTOMERS = ["고객 A", "고객 B"];

/** 여러 번 실행해도 같은 결과가 되도록 이미 있는 행은 건너뛴다. */
export async function runSeed(connectionString: string) {
  const { db, close } = createDatabase(connectionString);
  try {
    await db.transaction(async (tx) => {
      const existing = await tx.query.organizations.findFirst({
        where: (table, { eq }) => eq(table.name, SEED_ORGANIZATION),
      });
      const organization =
        existing ?? (await tx.insert(organizations).values({ name: SEED_ORGANIZATION }).returning())[0];
      await tx
        .insert(customers)
        .values(SEED_CUSTOMERS.map((name) => ({ organizationId: organization.id, name })))
        .onConflictDoNothing();
    });
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 필요합니다.");
  runSeed(url).then(
    () => console.log("시드 데이터를 넣었습니다."),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
