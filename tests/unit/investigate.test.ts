import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { git, inRepository, revision } from "../../packages/cli/src/engineering";
import { excerpt, find, investigate, literals, placesFor, type Place } from "../../packages/cli/src/investigate";
import type { ask } from "../../packages/cli/src/local-ai";
import { plainText } from "../../packages/cli/src/shared/jira";
import { readable } from "../../packages/cli/src/shared/protocol";

/** 코드에서 원인 찾기(코드·상태 정의서 21.3). 저장소는 진짜 Git, AI는 가짜다. */
let root = "";
const places: Place[] = [];
const files: Record<string, Record<string, string>> = {
  "demo/web": { "src/quote-page.tsx": "const title = \"견적 저장\";\napi.post(\"/api/quotes\");\n", "src/other.ts": "export const other = 1;\n" },
  "demo/oas": { "modules/quote.yaml": "/api/quotes:\n  post:\n    operationId: saveQuote\n" },
  "demo/server": {
    "src/QuoteService.java": "class QuoteService {\n  String password = \"hunter2-secret\";\n  void saveQuote() { validate(); }\n}\n",
    "src/main/resources/application-prod.yml": "saveQuote: private-setting\n",
  },
};
const task = (description: string | null = "견적 저장을 누르면 /api/quotes 오류가 납니다") => ({ id: "1", title: "견적 저장 오류", description, version: 1,
  work: { repositories: Object.keys(files), events: [], sources: [], missing: [] } });
const choice = { provider: "claude" as const, model: "" };
const live = () => new AbortController().signal;
const replies = (...answers: object[]) => {
  const prompts: string[] = [];
  const send: typeof ask = async (_choice, prompt) => {
    prompts.push(prompt);
    return "답입니다.\n```json\n" + JSON.stringify(answers.shift()) + "\n```";
  };
  return { prompts, send };
};

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "investigate-")));
  for (const [repo, tree] of Object.entries(files)) {
    const cwd = join(root, repo);
    for (const [path, text] of Object.entries(tree)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
    await inRepository(cwd, async () => {
      await git("init", "-b", "main");
      await git("remote", "add", "origin", `https://github.com/${repo}.git`);
      await git("add", ".");
      await git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "initial");
      places.push({ repo, cwd, sha: await revision() });
    });
  }
});
afterAll(() => rm(root, { recursive: true, force: true }));

it("세 저장소를 함께 찾아 저장소마다 확인된 근거만 남기고, 고칠 파일을 앞에 둔다", async () => {
  // 커밋하지 않은 변경은 읽지 않는다.
  await writeFile(join(places[2].cwd, "src/QuoteService.java"), "uncommitted_text");
  const { prompts, send } = replies(
    { terms: ["견적 저장", "saveQuote"] },
    { files: [{ repo: "demo/web", path: "src/quote-page.tsx" }, { repo: "demo/web", path: "../../etc/passwd" }], terms: ["QuoteService"] },
    { files: [{ repo: "demo/oas", path: "modules/quote.yaml" }, { repo: "demo/server", path: "src/QuoteService.java" }], terms: ["more"] },
    { note: "서버 검증에서 실패합니다", cause: "demo/server", evidence: [
      { repo: "demo/web", path: "src/quote-page.tsx", line: 2, fix: false },
      { repo: "demo/server", path: "src/QuoteService.java", line: 1, fix: false },
      { repo: "demo/server", path: "src/QuoteService.java", line: 3, fix: true },
      { repo: "demo/server", path: "src/QuoteService.java", line: 99, fix: true },
      { repo: "demo/web", path: "src/other.ts", line: 1, fix: true }] },
  );
  const save = vi.fn(async () => undefined);
  const result = await investigate(choice, task(), places, live(), vi.fn(), save, send);
  expect(prompts).toHaveLength(4);
  const sent = prompts.join("\n");
  for (const hidden of ["hunter2", "private-setting", "application-prod", "uncommitted_text", root]) expect(sent).not.toContain(hidden);
  expect(prompts[3]).toContain("3|   void saveQuote()");
  expect(save.mock.calls.map(([work]: unknown[]) => work)).toEqual([
    expect.objectContaining({ kind: "analysis", repo: "demo/web", sha: places[0].sha, files: ["src/quote-page.tsx:2"] }),
    expect.objectContaining({ kind: "analysis", repo: "demo/server", sha: places[2].sha, files: ["src/QuoteService.java:3", "src/QuoteService.java:1"] }),
  ]);
  expect(result).toContain("원인이 있는 저장소: demo/server");
  expect(result).toContain("고칠 파일\ndemo/server\n- src/QuoteService.java");
});

it("근거가 읽은 파일에 없거나 관련 코드를 못 찾으면 기록하지 않는다", async () => {
  const save = vi.fn(async () => undefined);
  const wrong = replies({ terms: ["견적"] }, { files: [{ repo: "demo/web", path: "src/quote-page.tsx" }], terms: [] },
    { note: "추정", cause: "", evidence: [{ repo: "demo/web", path: "src/other.ts", line: 1, fix: true }] });
  await expect(investigate(choice, task(null), places, live(), vi.fn(), save, wrong.send)).rejects.toThrow("코드 근거가 없습니다");
  await expect(investigate(choice, task(null), places, live(), vi.fn(), save, replies({ terms: ["없는말"] }, { files: [], terms: [] }).send)).rejects.toThrow("관련 코드를 찾지 못했습니다");
  await expect(investigate(choice, task(null), places, live(), vi.fn(), save, async () => "모르겠습니다")).rejects.toThrow("형식");
  await expect(investigate(choice, task(null), places, AbortSignal.abort(), vi.fn(), save, wrong.send)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});

it("프로젝트에 연결된 저장소만 읽고, 드문 말이 있는 파일을 앞에 둔다", async () => {
  const related = [places[1], places[2]];
  const log = vi.fn();
  const linked = await placesFor({ ...task(), work: { ...task().work, repositories: ["demo/web", "Demo/Server"] } }, places[0], related, log);
  expect(linked.map(({ repo }) => repo)).toEqual(["demo/web", "Demo/Server"]);
  expect(log.mock.calls[0][0]).toContain("demo/oas");
  expect((await find([places[0]], ["const", "견적 저장"])).map(({ path }) => path)).toEqual(["src/quote-page.tsx", "src/other.ts"]);
});

it("긴 파일은 일치한 곳 둘레만 줄 번호와 함께 보내고, 설정 파일은 고르지 않는다", () => {
  const source = Array.from({ length: 2000 }, (_, i) => i === 1499 ? "needle" : "line " + i).join("\n");
  const part = excerpt(source, ["needle"], 1000);
  expect(part.length).toBeLessThanOrEqual(1010);
  expect(part).toContain("1500| needle");
  expect(["a/application.yml", "docker-compose.dev.yaml", "k8s/db-secret.yaml", "pnpm-lock.yaml", "image.png", ".env"].filter(readable)).toEqual([]);
  expect(["src/a.ts", "modules/quote.yaml", "locales/kr/a.json", "src/SecretService.java"].filter(readable)).toHaveLength(4);
  expect(literals("GET /api/quotes/{id} 에서 saveQuote 와 QUOTE_LOCKED")).toEqual(["/api/quotes/{id}", "saveQuote", "QUOTE_LOCKED"]);
  expect(plainText({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: ["가", "나"].map((text) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })) }] }] })).toBe("가 | 나\n");
});
