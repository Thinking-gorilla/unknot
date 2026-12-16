import { execFileSync, spawn } from "node:child_process";
import { appendFile, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { localOrigin } from "./local.mjs";
import { temporaryPostgres } from "./postgres.mjs";

const { values } = parseArgs({ options: {
  output: { type: "string" }, origin: { type: "string" }, fixture: { type: "string" },
  browser: { type: "string", default: "unchecked" }, "browser-note": { type: "string" },
  "release-tests": { type: "boolean" },
} });
if (!values.output || !["ready", "blocked", "unchecked"].includes(values.browser) || (values.browser === "blocked" && !values["browser-note"])) {
  throw new Error("--output <새 회차 폴더>를 지정하세요. 브라우저가 차단되면 --browser blocked --browser-note <사유>를 사용하세요.");
}
const output = values.output;
const origin = localOrigin(values.origin);
const report = join(output, "report.md");
const script = (name) => fileURLToPath(new URL(name, import.meta.url));
const cell = (text) => String(text).replace(/[\r\n]+/g, " ").replaceAll("|", "\\|");
const label = { ready: "접속 확인", blocked: "차단", unchecked: "미확인" }[values.browser];
const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
const gitStatus = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
const source = gitStatus ? `${revision} (작업 트리 변경 포함)` : revision;

await mkdir(output, { recursive: true });
await writeFile(report, `# unknot 로컬 QA\n\n- 실행 시각 ${new Date().toISOString()}\n- 소스 ${source}\n- 웹 ${origin}\n- 브라우저 ${label}${values["browser-note"] ? " · " + cell(values["browser-note"]) : ""}\n`, { flag: "wx" });
await mkdir(join(output, "evidence"), { recursive: true });

const results = [];
async function run(name, log, command, args, env = process.env) {
  const file = await open(join(output, log), "wx");
  let outcome;
  try {
    console.log(`실행 중 ${name}`);
    const child = spawn(command, args, { env, stdio: ["ignore", file.fd, file.fd] });
    outcome = await new Promise((resolve) => {
      child.once("error", ({ code }) => resolve(`실행 오류 ${code}`));
      child.once("exit", (code, signal) => resolve(signal ?? code));
    });
  } finally {
    await file.close();
  }
  results.push({ name, log, outcome });
  console.log(`완료 ${name} · ${outcome}`);
}

if (!values["release-tests"]) {
  await run("스모크", "smoke.md", process.execPath, [script("smoke.mjs"), origin]);
  const args = [script("api.mjs"), "--origin", origin, "--output", join(output, "api.json")];
  if (values.fixture) args.push("--fixture", values.fixture);
  await run("기능 API", "api.log", process.execPath, args);
}

let postgres;
try {
  postgres = await temporaryPostgres();
  const test = values["release-tests"] ? ["tests/integration/repository-release-plans.test.ts"] : [];
  await run(test.length ? "릴리즈 통합 테스트" : "전체 테스트", "vitest.log", "pnpm", ["test", ...test], { ...process.env, TEST_DATABASE_URL: postgres.url });
} catch {
  results.push({ name: "저장소 통합 테스트", outcome: "임시 PostgreSQL 또는 실행 준비 차단" });
} finally {
  postgres?.close();
}

if (!values["release-tests"]) {
  for (const name of ["lint", "typecheck", "build"]) {
    await run(name, `${name}.log`, "pnpm", [name]);
  }
}

const table = ["", "## 자동 검사", "", "| 검사 | 판정 | 종료 코드 또는 사유 | 증거 |", "| --- | --- | --- | --- |"];
for (const { name, log, outcome } of results) {
  const result = outcome === 0 ? "통과" : typeof outcome === "number" ? "확인 필요" : "차단";
  table.push(`| ${name} | ${result} | ${cell(outcome)} | ${log ? `[${log}](${log})` : "없음"} |`);
}

if (!values["release-tests"]) {
  const api = await readFile(join(output, "api.json"), "utf8").then(JSON.parse).catch(() => null);
  const test = results.find(({ name }) => name === "전체 테스트");
  table.push("", "## 기능별 판정", "", "| 단계 | UI | API | 통합 테스트 | 관찰 결과 |", "| --- | --- | --- | --- | --- |");
  const ui = values.browser === "blocked" ? "차단" : "미실행";
  for (const id of ["T01", "A01", "A02", "C01", "D01-1:1", "D01-그룹", "R01"]) {
    const result = api?.checks.find((row) => row.id === id);
    const integration = test?.outcome === 0 ? "전체 테스트에 포함" : "로그 확인";
    table.push(`| ${id} | ${ui} | ${result?.result ?? "차단"} | ${integration} | ${cell(result?.observed ?? "API 결과를 읽을 수 없습니다.")} |`);
  }
  if (api) table.push("", `사전조건, 회차 ${api.tag}, 대상 ID는 [API 결과](api.json)에 기록했다.`);
}

await appendFile(report, table.join("\n") + "\n");
console.log(`보고서 ${report}`);
if (results.some(({ outcome }) => outcome !== 0)) process.exitCode = 1;
