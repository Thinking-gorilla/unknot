import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { git, inRepository, revision } from "../../packages/cli/src/engineering";
import { applyEdits, runAI } from "../../packages/cli/src/local-ai";
import { specSchema, validateSpec } from "../../packages/cli/src/agent-protocol";

it("허용한 모델만 선택하고 중지 또는 모호한 대상에는 변경을 적용하지 않는다", async () => {
  const device = { repo: "demo/web", name: "PC", path: "/test", verify: false, qa: false,
    tools: [{ provider: "ollama" as const, models: ["approved"] }] };
  const spec = specSchema.parse({ action: "edit", paths: ["file.ts"], choices: { edit: { provider: "ollama", model: "other" } } });
  expect(() => validateSpec(spec, device)).toThrow();
  const files = new Map([["file.ts", "repeat repeat"]]);
  for (const [path, before] of [["other.ts", "repeat"], ["file.ts", "repeat"], ["file.ts", "missing"]]) {
    const data = { note: "test", edits: [{ path, before, after: "new" }] };
    await expect(applyEdits(".", files, JSON.stringify(data), new AbortController().signal)).rejects.toThrow("원문");
  }
});

it("로컬 모델이 선택한 파일만 분석하고 수정한 뒤 리뷰에서 수정 결과를 확인한다", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agent-test-")));
  const responses = [
    JSON.stringify({ note: "초기값 수정", evidence: [{ path: "page.ts", line: 1 }] }),
    JSON.stringify({ note: "수정", edits: [{ path: "page.ts", before: "page = 0", after: "page = 1" }] }),
    "검토 결과",
  ];
  const fetchModel = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://127.0.0.1:1234/v1/chat/completions");
    expect(init.body).not.toContain("private_text");
    return Response.json({ choices: [{ message: { content: responses.shift() } }] });
  });
  vi.stubGlobal("fetch", fetchModel);
  try {
    await inRepository(root, async () => {
      await git("init", "-b", "main");
      await writeFile(join(root, "page.ts"), "const page = 0;\n");
      await writeFile(join(root, "extra.ts"), "private_text");
      await symlink(join(root, "extra.ts"), join(root, "link.ts"));
      await git("add", "page.ts", "extra.ts", "link.ts");
      await git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "initial");
      const choice = { provider: "lmstudio", model: "test" };
      const spec = specSchema.parse({ action: "flow", paths: ["page.ts"], choices: { analyze: choice, edit: choice, review: choice } });
      const task = { id: "1", title: "검증", description: null, version: 1, work: { repositories: ["demo/web"], events: [], sources: [], missing: [] } };
      const save = vi.fn(async () => undefined);
      const run = async (paths: string[], signal: AbortSignal) => runAI({ ...spec, paths }, root, task, "demo/web", await revision(), signal, vi.fn(), save);
      await expect(run(["link.ts"], new AbortController().signal)).rejects.toThrow("일반 파일");
      await expect(run(["page.ts"], AbortSignal.abort())).rejects.toThrow();
      expect(fetchModel).not.toHaveBeenCalled();
      await run(["page.ts"], new AbortController().signal);
      expect(fetchModel).toHaveBeenCalledTimes(3);
      expect(fetchModel.mock.calls[2][1].body).toContain("page = 1");
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: "analysis", files: ["page.ts:1"] }));
      expect(await readFile(join(root, "page.ts"), "utf8")).toBe("const page = 1;\n");
    });
  } finally {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
