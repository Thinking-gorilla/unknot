// 설계 스키마(docs/DB설계서/스키마.sql)가 빈 DB에서 끝까지 실행되는지, 테이블 정의서와 컬럼이 같은지 확인한다.
// 사용: DATABASE_URL=postgres://… node scripts/check-design.mjs  (임시 DB를 만들었다가 지운다)
import { readFileSync } from "node:fs";
import pg from "pg";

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
} catch (error) {
  failed = true;
  console.error("스키마.sql 실행 실패:", error.message);
} finally {
  await db.end().catch(() => {});
  await admin.query(`drop database if exists ${name}`);
  await admin.end();
}
process.exit(failed ? 1 : 0);
