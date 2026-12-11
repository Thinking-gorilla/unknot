// 설계 스키마(docs/DB설계서/스키마.sql)가 빈 DB에서 끝까지 실행되는지, 테이블 정의서와 컬럼이 같은지 확인한다.
// 사용: DATABASE_URL=postgres://… node scripts/check-design.mjs  (임시 DB를 만들었다가 지운다)
import { readFileSync } from "node:fs";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

/** 컬럼·제약·인덱스·트리거를 이름 없이 한 줄씩 뽑는다. */
async function structure(client) {
  const out = new Set();
  const q = async (text) => (await client.query(text)).rows;
  for (const r of await q(`select table_name t, column_name c, udt_name u, is_nullable n, coalesce(column_default, '') d, is_identity i
      from information_schema.columns where table_schema = 'public'`))
    out.add(`column ${r.t}.${r.c} ${r.u} null=${r.n} default=${r.d} identity=${r.i}`);
  for (const r of await q(`select conrelid::regclass::text t, pg_get_constraintdef(oid) d from pg_constraint
      where connamespace = 'public'::regnamespace and contype <> 'n'`))
    out.add(`constraint ${r.t} ${r.d}`);
  for (const r of await q(`select tablename t, indexdef d from pg_indexes where schemaname = 'public'`))
    out.add(`index ${r.t} ${r.d.replace(/INDEX \S+ ON/, "INDEX ON")}`);
  for (const r of await q(`select tgrelid::regclass::text t, pg_get_triggerdef(oid) d from pg_trigger
      where not tgisinternal and tgrelid::regclass::text not like 'drizzle.%'`))
    out.add(`trigger ${r.t} ${r.d}`);
  return out;
}

const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!base) throw new Error("DATABASE_URL이 필요합니다");
const name = `unknot_design_${process.pid}`;
const admin = new pg.Client({ connectionString: base });
await admin.connect();
await admin.query(`create database ${name}`);
const url = new URL(base);
url.pathname = `/${name}`;
const db = new pg.Client({ connectionString: url.toString() });
let failed = false;
try {
  await db.connect();
  await db.query(readFileSync("docs/DB설계서/스키마.sql", "utf8"));
  const { rows } = await db.query(
    "select table_name, column_name from information_schema.columns where table_schema = 'public'",
  );
  const inDb = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  const tables = new Set(rows.map((r) => r.table_name));

  // 테이블 정의서: "### `테이블`" 제목 아래 표의 첫 칸에 적힌 컬럼 이름을 모은다.
  // "### `a` · `b`"처럼 묶은 절은 첫 칸이 테이블, 둘째 칸이 컬럼 목록이다.
  const inDoc = new Set();
  let current = [];
  for (const line of readFileSync("docs/DB설계서/02_테이블정의서.md", "utf8").split("\n")) {
    if (/^#{1,4} /.test(line)) {
      current = [...line.matchAll(/`(\w+)`/g)].map((m) => m[1]).filter((t) => tables.has(t));
      continue;
    }
    if (!line.startsWith("|") || current.length === 0) continue;
    const cells = line.split("|").map((c) => c.trim());
    const names = (text) => text.match(/[a-z][a-z_0-9]*/g) ?? [];
    if (current.length === 1) for (const c of names(cells[1])) inDoc.add(`${current[0]}.${c}`);
    else if (current.includes(cells[1])) for (const c of names(cells[2])) inDoc.add(`${cells[1]}.${c}`);
  }
  const onlyDb = [...inDb].filter((c) => !inDoc.has(c)).sort();
  const onlyDoc = [...inDoc].filter((c) => !inDb.has(c) && tables.has(c.split(".")[0])).sort();
  console.log(`스키마.sql: 테이블 ${tables.size}개, 컬럼 ${inDb.size}개`);
  if (onlyDb.length) console.error("테이블 정의서에 없는 컬럼:", onlyDb.join(", "));
  if (onlyDoc.length) console.error("스키마.sql에 없는 컬럼:", onlyDoc.join(", "));
  failed = onlyDb.length > 0 || onlyDoc.length > 0;
  if (!failed) console.log("테이블 정의서와 스키마.sql의 컬럼이 같습니다");

  // 마이그레이션(drizzle/)이 스키마.sql과 같은 구조를 만드는지 이름을 뺀 정의끼리 비교한다.
  await admin.query(`create database ${name}_m`);
  const murl = new URL(base);
  murl.pathname = `/${name}_m`;
  const mpool = new pg.Pool({ connectionString: murl.toString() });
  try {
    await migrate(drizzle(mpool), { migrationsFolder: "drizzle" });
    const mdb = { query: (q) => mpool.query(q) };
    const a = await structure(db);
    const b = await structure(mdb);
    const onlyA = [...a].filter((x) => !b.has(x)).sort();
    const onlyB = [...b].filter((x) => !a.has(x)).sort();
    for (const x of onlyA) console.error("스키마.sql에만:", x);
    for (const x of onlyB) console.error("마이그레이션에만:", x);
    if (onlyA.length || onlyB.length) failed = true;
    else console.log(`마이그레이션과 스키마.sql의 구조가 같습니다 (항목 ${a.size}개)`);
  } finally {
    await mpool.end();
    await admin.query(`drop database if exists ${name}_m`);
  }
} catch (error) {
  failed = true;
  console.error("스키마.sql 실행 실패:", error.message);
} finally {
  await db.end().catch(() => {});
  await admin.query(`drop database if exists ${name}`);
  await admin.end();
}
process.exit(failed ? 1 : 0);
