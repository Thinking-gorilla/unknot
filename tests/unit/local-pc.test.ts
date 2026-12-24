import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { commandsFor, inspect, search } from "../../packages/cli/src/folders";
import { createPc } from "../../packages/cli/src/pc";
import type { PcAnswer, PcInfo, PcRequest, PcSync } from "../../packages/cli/src/shared/protocol";
import { readFolders, writeFolders, type SavedFolder } from "../../packages/cli/src/store";

let root: string;
const repository = (path: string, origin?: string, files: Record<string, string> = {}) => {
  const at = join(root, path);
  mkdirSync(at, { recursive: true });
  execFileSync("git", ["init", "-q", at]);
  if (origin) execFileSync("git", ["-C", at, "remote", "add", "origin", origin]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(at, name), text);
  return at;
};
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "unknot-folders-")));
  repository("work/web", "git@github.com:demo/web.git", { "package.json": JSON.stringify({ scripts: { test: "vitest", lint: "eslint", deploy: "rm -rf /" } }), "pnpm-lock.yaml": "" });
  repository("work/team/server", "https://github.com/demo/server.git", { "build.gradle": "", gradlew: "" });
  repository("work/a/b/deep", "https://github.com/demo/deep.git");
  repository("work/none");
  repository("work/node_modules/lib", "https://github.com/demo/lib.git");
  repository("other/web", "https://github.com/Demo/Web.git");
  symlinkSync(join(root, "other"), join(root, "work/link"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("고른 폴더 아래 두 단계까지 GitHub 저장소만 찾고, 폴더에 있는 검증 명령만 제안한다", async () => {
  expect(await search(join(root, "work"))).toEqual({ limited: false, skipped: 1, found: [
    { path: join(root, "work/team/server"), repo: "demo/server", commands: ["./gradlew classes", "./gradlew test"] },
    { path: join(root, "work/web"), repo: "demo/web", commands: ["pnpm run lint", "pnpm run test"] },
  ] });
  expect((await search(join(root, "work/web"))).found).toHaveLength(1);
  await expect(search("/")).rejects.toThrow("너무 넓습니다");
  await expect(inspect(join(root, "work"))).rejects.toThrow("맨 위 폴더");
  expect(await commandsFor(join(root, "work/none"))).toEqual([]);
});

it("등록한 폴더를 서버마다 따로 저장한다", () => {
  vi.stubEnv("UNKNOT_CONFIG_DIR", join(root, "config"));
  try {
    writeFolders("https://a.test", [{ path: "/a", verify: ["pnpm", "test"] }]);
    writeFolders("https://b.test", [{ path: "/b" }]);
    expect(readFolders("https://a.test")).toEqual([{ path: "/a", verify: ["pnpm", "test"] }]);
    expect(readFolders("https://c.test")).toEqual([]);
  } finally { vi.unstubAllEnvs(); }
});

/** 서버를 흉내 낸다. 요청을 하나 주고 PC의 답을 기다린다. */
async function harness(options: { choose?: (signal: AbortSignal) => Promise<string | null>; saved?: SavedFolder[] } = {}) {
  let next: { id: string; request: PcRequest } | null = null;
  let current: string | undefined;
  let ready: string[] = [];
  let info!: PcInfo;
  const answers = new Map<string, PcAnswer>();
  const save = vi.fn();
  const jobs: { path: string; finish: () => void }[] = [];
  const clock = { now: Date.now() };
  const pc = await createPc({
    name: "PC", qa: false, tools: [], saved: options.saved ?? [], save, print: () => undefined, timing: { poll: 5 }, now: () => clock.now,
    deviceId: (path) => path, choose: options.choose ?? (async () => join(root, "work")),
    open: (folder) => ({
      fetch: async () => ({}), stop: () => undefined,
      runJob: () => new Promise((done) => jobs.push({ path: folder().path, finish: () => { ready = []; done(undefined); } })),
    }),
    sync: async (body): Promise<PcSync> => {
      info = body.info;
      if (body.answer) answers.set(body.answer.id, body.answer);
      const request = next;
      next = null;
      return { request, current: !!body.working && body.working === current, ready };
    },
  });
  const done = pc.start();
  const ask = (request: PcRequest) => {
    const id = crypto.randomUUID();
    current = id;
    next = { id, request };
    return id;
  };
  const send = async (request: PcRequest) => {
    const id = ask(request);
    await vi.waitFor(() => expect(answers.has(id)).toBe(true), { timeout: 5000 });
    return answers.get(id)!;
  };
  return { pc, send, ask, answers, save, jobs, clock, info: () => info, cancel: () => { current = undefined; }, ready: (ids: string[]) => { ready = ids; }, close: async () => { pc.stop(); await done; } };
}

it("PC에서 고른 폴더에서 찾은 경로와 명령만 등록한다", async () => {
  const web = join(root, "work/web");
  const h = await harness();
  try {
    // 찾기 전에는 웹이 보낸 경로를 받지 않는다.
    expect(await h.send({ kind: "add", items: [{ path: web, verify: null }] })).toMatchObject({ state: "failed" });
    expect((await h.send({ kind: "find" })).found).toHaveLength(2);
    expect(await h.send({ kind: "add", items: [{ path: join(root, "other/web"), verify: null }] })).toMatchObject({ state: "failed" });
    expect(await h.send({ kind: "add", items: [{ path: web, verify: "rm -rf /" }] })).toMatchObject({ state: "failed" });
    expect(await h.send({ kind: "add", items: [{ path: web, verify: "pnpm run deploy" }] })).toMatchObject({ state: "failed" });
    expect(h.save).not.toHaveBeenCalled();
    expect(await h.send({ kind: "add", items: [{ path: web, verify: "pnpm run test" }, { path: join(root, "work/team/server"), verify: null }] })).toMatchObject({ state: "done" });
    expect(h.save).toHaveBeenLastCalledWith([{ path: join(root, "work/team/server"), verify: undefined }, { path: web, verify: ["pnpm", "run", "test"] }]);
    await vi.waitFor(() => expect(h.info().folders.map(({ repo }) => repo)).toEqual(["demo/server", "demo/web"]));
    expect(await h.send({ kind: "verify", path: web, verify: "pnpm run lint" })).toMatchObject({ state: "done" });
    await vi.waitFor(() => expect(h.info().folders[1].verify).toBe("pnpm run lint"));
    // 시간이 지난 목록으로는 등록할 수 없다.
    h.clock.now += 16 * 60_000;
    expect(await h.send({ kind: "add", items: [{ path: web, verify: null }] })).toMatchObject({ state: "failed" });
  } finally { await h.close(); }
});

it("실행 중인 폴더는 바꾸지 않고, 다른 폴더의 작업은 함께 실행한다", async () => {
  const web = join(root, "work/web"), server = join(root, "work/team/server");
  const h = await harness({ saved: [{ path: web }, { path: server }, { path: join(root, "gone") }] });
  try {
    h.ready([web, server]);
    await vi.waitFor(() => expect(h.jobs.map(({ path }) => path).sort()).toEqual([server, web].sort()));
    expect(await h.send({ kind: "remove", path: web })).toMatchObject({ state: "failed", message: expect.stringContaining("실행 중") });
    expect(h.jobs).toHaveLength(2);
    h.jobs.forEach(({ finish }) => finish());
    await vi.waitFor(async () => expect(await h.send({ kind: "remove", path: web })).toMatchObject({ state: "done" }));
    await vi.waitFor(() => expect(h.info().folders.map(({ path }) => path)).not.toContain(web));
    expect(h.info().folders.find(({ path }) => path.endsWith("gone"))).toMatchObject({ error: expect.stringContaining("폴더가 없습니다") });
  } finally { await h.close(); }
});

it("취소하면 선택 창을 닫고, PC에서 취소하면 아무것도 바꾸지 않는다", async () => {
  const closed = vi.fn();
  let opened = 0;
  const h = await harness({ choose: (signal) => ++opened > 1 ? Promise.resolve(null) : new Promise((_, reject) => signal.addEventListener("abort", () => { closed(); reject(signal.reason); })) });
  try {
    const id = h.ask({ kind: "find" });
    await vi.waitFor(() => expect(opened).toBe(1));
    h.cancel();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(h.answers.has(id)).toBe(false);
    expect(await h.send({ kind: "find" })).toMatchObject({ state: "cancelled" });
    expect(h.save).not.toHaveBeenCalled();
  } finally { await h.close(); }
});

it("저장소를 옮기면 이유와 함께 쓸 수 없다고 알린다", async () => {
  const at = repository("moving/app", "https://github.com/demo/app.git");
  renameSync(at, join(root, "moving/app2"));
  const h = await harness({ saved: [{ path: at }] });
  try {
    await vi.waitFor(() => expect(h.info().folders[0]).toMatchObject({ path: at, error: expect.any(String) }));
    expect(h.info().folders[0].repo).toBeUndefined();
  } finally { await h.close(); }
});
