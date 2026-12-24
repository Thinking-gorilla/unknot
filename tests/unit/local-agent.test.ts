import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLoop, fit, TIMING, type Loop, type SyncResult } from "../../packages/cli/src/agent-loop";
import { run as runCli } from "../../packages/cli/src/commands";
import { git, inRepository, revision } from "../../packages/cli/src/engineering";
import { RemoteError } from "../../packages/cli/src/errors";
import { applyEdits, askCli, buildPrompt, childEnv, commandFor, loginState, runAI, type Help, type Run } from "../../packages/cli/src/local-ai";
import { checkServer } from "../../packages/cli/src/server-url";
import { OUTDATED_MESSAGE, specSchema, validateSpec, type Report } from "../../packages/cli/src/shared/protocol";
import { planSchema } from "../../packages/cli/src/browser-qa";
import { deviceIdFor } from "../../packages/cli/src/store";
import { connectWorkspace, remoteError } from "../../packages/cli/src/workspace";
import { runDevelopment } from "../../packages/cli/src/work";
import { ownPull, taskBranch } from "@/lib/task-work";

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

// ── 에이전트의 수신·보고 순서 ─────────────────────────────────────────

const JOB = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const jobOf = (spec: object) => ({ id: JOB, taskId: TASK, version: 1, spec });
const commitJob = jobOf({ action: "commit", paths: ["page.ts"], note: "수정" });
const verifyJob = jobOf({ action: "verify" });
const offline = () => new RemoteError("서버에 연결할 수 없습니다");

/** 가짜 시계와 서버. 대기는 시각만 옮기고 바로 돌아온다. */
function harness(answer: (report: Report | undefined, at: number, calls: number) => SyncResult | Promise<SyncResult>, work: Loop["work"], validate: Loop["validate"] = () => undefined) {
  let at = 0;
  const sleeps: number[] = [];
  const sent: (Report | undefined)[] = [];
  const printed: string[] = [];
  const loop = createLoop({
    sync: async (report) => {
      sent.push(report);
      return answer(report, at, sent.length);
    },
    validate, work,
    print: (text) => printed.push(text),
    now: () => at,
    sleep: async (ms, signal) => {
      if (signal?.aborted) return;
      sleeps.push(ms);
      at += ms;
      await new Promise((done) => setImmediate(done));
    },
  });
  return { loop, sleeps, sent, printed, now: () => at, finals: () => sent.filter((report) => report?.finish) };
}
/** 진행 보고가 n번 나갈 때까지 실행 중인 척한다. */
const until = (h: { sent: unknown[] }, pings: number) => new Promise<void>((done) => {
  const check = () => h.sent.length >= pings ? done() : setImmediate(check);
  check();
});

describe("로컬 에이전트의 보고", () => {
  it("진행 보고가 몇 번 실패해도 실행을 멈추지 않고, 한도 응답은 알려 준 시각까지 기다린다", async () => {
    let aborted = false;
    const h = harness((report, at, calls) => {
      if (report?.finish) return {};
      if (calls === 1) throw offline();
      if (calls === 2) throw new RemoteError("요청이 많습니다", { status: 429, code: "RATE_LIMITED", retryAt: at + 20_000 });
      return {};
    }, async (_job, { signal }) => {
      await until(h, 4);
      aborted = signal.aborted;
    });
    const state = await h.loop.runJob(verifyJob);
    expect(aborted).toBe(false);
    expect(state?.finish).toBe("success");
    expect(h.sleeps.slice(0, 3)).toEqual([TIMING.poll, TIMING.poll, 20_000]);
    expect(h.finals()).toHaveLength(1);
  });

  it("중지할 수 있는 동작은 40초 동안 보고하지 못했을 때만 멈추고 cancelled로 보고한다", async () => {
    let stoppedAt = -1;
    const h = harness((report) => {
      if (report?.finish) return {};
      throw offline();
    }, (_job, { signal }) => new Promise((_done, fail) => signal.addEventListener("abort", () => {
      stoppedAt = h.now();
      fail(Error("중지"));
    })));
    const state = await h.loop.runJob(verifyJob);
    expect(stoppedAt).toBeGreaterThanOrEqual(TIMING.lost);
    expect(stoppedAt).toBeLessThan(45_000);
    expect(state?.finish).toBe("cancelled");
    expect(state?.log).toContain("보고하지 못해");
  });

  it("되돌릴 수 없는 동작은 보고가 계속 실패하고 서버가 중지를 알려도 끝까지 실행해 실제 결과를 보고한다", async () => {
    let aborted = true;
    let failures = 0;
    const h = harness((report, at) => {
      if (!report?.finish) {
        if (at < 60_000) throw offline();
        return { stop: true };
      }
      // 마지막 보고도 두 번 실패한 뒤에 전달된다.
      if (failures++ < 2) throw offline();
      return { stop: true };
    }, async (_job, { signal, state }) => {
      await until(h, 30);
      aborted = signal.aborted;
      state.result = "abc1234 수정";
    });
    const state = await h.loop.runJob(commitJob);
    expect(h.now()).toBeGreaterThan(60_000);
    expect(aborted).toBe(false);
    expect(state).toMatchObject({ jobId: JOB, finish: "success", result: "abc1234 수정" });
    const finals = h.finals();
    expect(finals).toHaveLength(3);
    expect(new Set(finals.map((report) => JSON.stringify(report))).size).toBe(1);
    // 마지막 보고가 전달된 뒤에야 새 작업을 확인한다.
    expect(h.sent.at(-1)?.finish).toBe("success");
  });

  it("중지 신호가 와도 실행이 끝까지 갔으면 성공으로, 실패했으면 실패로 보고한다", async () => {
    const stop = () => ({ stop: true });
    const done = harness(stop, async () => { await until(done, 2); });
    expect((await done.loop.runJob(verifyJob))?.finish).toBe("success");
    const failed = harness(stop, async () => {
      await until(failed, 2);
      throw Error("git commit 실패: nothing to commit\nunk_abcdefghijklmnop 둘째 줄");
    });
    const state = await failed.loop.runJob(commitJob);
    expect(state?.finish).toBe("failed");
    expect(state?.log).toContain("nothing to commit");
    expect(state?.log).not.toContain("둘째 줄");
  });

  it("마지막 보고는 다시 보내도 소용없는 거절이면 멈추고, 10분이 지나면 포기한다", async () => {
    const refused = harness(() => { throw new RemoteError("지금 상태에서는 할 수 없는 동작입니다.", { code: "INVALID_TRANSITION" }); }, async () => undefined);
    expect(await refused.loop.deliver({ jobId: JOB, log: "", finish: "success" })).toBe(false);
    expect(refused.sent).toHaveLength(1);
    const down = harness(() => { throw offline(); }, async () => undefined);
    expect(await down.loop.deliver({ jobId: JOB, log: "", finish: "success" })).toBe(false);
    expect(down.now()).toBeGreaterThanOrEqual(TIMING.finalWindow);
    expect(Math.max(...down.sleeps)).toBeLessThanOrEqual(TIMING.finalMax);
    expect(down.printed.join()).toContain("보고하지 못했습니다");
  });

  it("이 PC에서 실행할 수 없거나 읽을 수 없는 작업은 실행하지 않고 failed로 보고한다", async () => {
    const work = vi.fn(async () => undefined);
    const invalid = harness(() => ({}), work, () => { throw Error("검증 명령이 설정되지 않았습니다."); });
    expect(await invalid.loop.runJob(verifyJob)).toMatchObject({ jobId: JOB, finish: "failed" });
    expect(invalid.finals()[0]?.log).toContain("검증 명령이 설정되지 않았습니다.");
    const unknown = harness(() => ({}), work);
    const state = await unknown.loop.runJob(jobOf({ action: "verify", command: "rm -rf /" }));
    expect(state?.finish).toBe("failed");
    expect(state?.log).toContain("pnpm cli:build");
    const nameless = harness(() => ({}), work);
    expect(await nameless.loop.runJob({ spec: { action: "verify" } })).toBeUndefined();
    expect(nameless.sent).toHaveLength(0);
    expect(work).not.toHaveBeenCalled();
  });

  it("서버와 형식 번호가 다르면 작업을 받지 않고 다시 빌드하라고 알린 뒤 끝낸다", async () => {
    const work = vi.fn(async () => undefined);
    const h = harness(() => ({ outdated: true, job: verifyJob }), work);
    expect(await h.loop.start()).toBe("outdated");
    expect(h.printed).toContain(OUTDATED_MESSAGE);
    expect(h.sent).toEqual([undefined]);
    expect(work).not.toHaveBeenCalled();
  });

  it("종료를 요청하면 중지할 수 있는 동작만 멈춘다", async () => {
    const waiting = (h: { loop: { stop(): void } }): Loop["work"] => async (_job, { signal }) => {
      h.loop.stop();
      if (signal.aborted) throw Error("중지");
    };
    const a: ReturnType<typeof harness> = harness(() => ({}), (job, running) => waiting(a)(job, running));
    expect((await a.loop.runJob(verifyJob))?.finish).toBe("cancelled");
    const b: ReturnType<typeof harness> = harness(() => ({}), (job, running) => waiting(b)(job, running));
    expect((await b.loop.runJob(commitJob))?.finish).toBe("success");
  });

  it("보고 크기를 서버 한도에 맞추고, 서버 오류를 다시 시도할 수 있는지로 나눈다", () => {
    const report = fit({ jobId: JOB, log: "가".repeat(6000), result: "나".repeat(20_000), diff: "다".repeat(16_000) });
    expect([report.log.length, report.result?.length, report.diff?.length]).toEqual([5000, 18_000, 15_000]);
    const limited = remoteError({ code: 429, message: 'Streamable HTTP error: Error POSTing to endpoint: {"error":{"code":"RATE_LIMITED","message":"요청이 많습니다.","retryAt":"2026-12-24T00:00:30.000Z"},"requestId":"req_1"}' });
    expect(limited.detail).toEqual({ status: 429, code: "RATE_LIMITED", retryAt: Date.parse("2026-12-24T00:00:30.000Z") });
    expect(limited.temporary).toBe(true);
    expect(remoteError(new TypeError("fetch failed")).temporary).toBe(true);
    expect(remoteError({ code: 401, message: "Streamable HTTP error: Error POSTing to endpoint: {}" }).temporary).toBe(false);
    expect(new RemoteError("x", { code: "TOKEN_NOT_ALLOWED" }).temporary).toBe(false);
    expect(new RemoteError("x", { code: "INTERNAL_ERROR" }).temporary).toBe(true);
  });
});

// ── AI 도구 실행 인수와 환경 ──────────────────────────────────────────

const CODEX_HELP = `Usage: codex exec [OPTIONS] [PROMPT]
  -m, --model <MODEL>
  -s, --sandbox <SANDBOX_MODE>  [possible values: read-only, workspace-write, danger-full-access]
      --skip-git-repo-check
      --ignore-user-config
      --ignore-rules
      --ephemeral
      --web-search <MODE>  [possible values: disabled, cached, live]
      --disable <FEATURE>
  -o, --output-last-message <FILE>`;
const help = (texts: Record<string, string>): Help => async (command, args) => texts[[command, ...args].join(" ")] ?? "";

describe("로컬 AI 도구 실행", () => {
  const env = { PATH: "/usr/bin", HOME: "/home/dev", OPENAI_API_KEY: "sk-provider", ANTHROPIC_API_KEY: "sk-ant",
    UNKNOT_TOKEN: "unk_secret", UNKNOT_VERIFY_ARGV: "[]", JIRA_TOKEN: "j", JIRA_EMAIL: "a@b.c", GH_TOKEN: "g", GITHUB_TOKEN: "g",
    DATABASE_URL: "postgres://u:p@h/db", AUTH_SECRET: "s", NPM_TOKEN: "n", STRIPE_SECRET_KEY: "k", SSH_AUTH_SOCK: "/tmp/agent" } as unknown as NodeJS.ProcessEnv;

  it("AI 도구에는 제공자 키만 남기고 다른 서비스의 토큰과 비밀값을 넘기지 않는다", () => {
    expect(Object.keys(childEnv(env)).sort()).toEqual(["ANTHROPIC_API_KEY", "HOME", "OPENAI_API_KEY", "PATH"]);
  });

  it("Codex는 읽기 전용 샌드박스와 빈 임시 폴더에서, 설치된 버전에 있는 옵션만으로 실행한다", async () => {
    const seen: { args: string[]; cwd: string; env: NodeJS.ProcessEnv; input: string; empty: boolean }[] = [];
    const run: Run = async (command, args, options) => {
      expect(command).toBe("codex");
      seen.push({ args, ...options, empty: !existsSync(join(options.cwd, ".git")) });
      await writeFile(args[args.indexOf("--output-last-message") + 1], "분석 결과");
      return "";
    };
    const texts = { "codex exec --help": CODEX_HELP, "codex features list": "shell_tool stable true\napps stable true\nmemories experimental false\n" };
    const answer = await askCli("codex", "gpt-test", "프롬프트 본문", new AbortController().signal, { run, help: help(texts), env });
    expect(answer).toBe("분석 결과");
    const [{ args, cwd, input, empty }] = seen;
    expect(args.slice(0, 3)).toEqual(["exec", "--model", "gpt-test"]);
    expect(args.join(" ")).toContain("--sandbox read-only");
    expect(args).toEqual(expect.arrayContaining(["--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--ignore-rules"]));
    expect(args.join(" ")).toContain("--web-search disabled");
    // 도움말과 기능 목록에 없는 옵션은 넣지 않는다.
    expect(args.filter((arg, i) => args[i - 1] === "--disable")).toEqual(["shell_tool", "apps"]);
    expect(args).not.toContain("--no-subagents");
    expect(args.join(" ")).not.toMatch(/workspace-write|danger|bypass|프롬프트/);
    expect(args.at(-1)).toBe("-");
    expect(input).toBe("프롬프트 본문");
    expect(empty).toBe(true);
    expect(cwd).not.toBe(process.cwd());
    expect(existsSync(cwd)).toBe(false);
    expect(seen[0].env.UNKNOT_TOKEN ?? seen[0].env.GH_TOKEN ?? seen[0].env.JIRA_TOKEN).toBeUndefined();
  });

  it("도구를 끄는 옵션이 없는 버전에서는 실행하지 않는다", async () => {
    const run = vi.fn<Run>(async () => "답");
    const signal = new AbortController().signal;
    await expect(askCli("codex", "", "p", signal, { run, help: help({ "codex exec --help": CODEX_HELP.replace("--ignore-user-config", "") }), env }))
      .rejects.toThrow("--ignore-user-config");
    await expect(askCli("claude", "", "p", signal, { run, help: help({ "claude --help": "--print\n--strict-mcp-config" }), env })).rejects.toThrow("--tools");
    await expect(askCli("gemini", "", "p", signal, { run, help: help({ "gemini --help": "--prompt\n--approval-mode <mode> (default, auto_edit, yolo)" }), env }))
      .rejects.toThrow("plan");
    await expect(askCli("gemini", "", "p", signal, { run, help: help({}), env })).rejects.toThrow("설치");
    expect(run).not.toHaveBeenCalled();
    expect(await commandFor("claude", "sonnet", "", help({ "claude --help": "--print\n--tools <tools...>\n--strict-mcp-config\n--no-session-persistence" })))
      .toEqual(["--model", "sonnet", "--print", "--tools", "", "--strict-mcp-config", "--no-session-persistence"]);
    expect(await commandFor("gemini", "", "", help({ "gemini --help": "-p, --prompt\n--approval-mode  [choices: default, auto_edit, yolo, plan]" })))
      .toEqual(["--approval-mode", "plan", "--prompt", expect.any(String)]);
  });

  it("프롬프트는 칸마다 가린 뒤 직렬화해, 가린 뒤에도 올바른 JSON이다", () => {
    const task = { title: '설정 "token": "abc\\"def" 확인', description: 'password: "p@ss word" 로 로그인. 문의 kim@example.com\n다음 줄',
      work: { repositories: [], sources: [], missing: [], events: [{ id: "1", createdAt: "", action: { kind: "solution", note: "토큰 unk_abcdefghijklmnop 폐기" } }] } };
    const files = new Map([["src/config.ts", 'const apiKey = "live-1234567890abcd";\nexport const limit: number = 1700000000000;\nconst token = read(req);\n']]);
    const prompt = buildPrompt("summary", task, '이전 결과 secret="x y"', files);
    const data = JSON.parse(prompt.split("\n").at(-1)!);
    expect(prompt).not.toMatch(/abc|p@ss|kim@|unk_abc|live-1234|x y/);
    expect(data.description).toContain("다음 줄");
    expect(data.history).toEqual(["토큰 [secret] 폐기"]);
    // 소스는 따옴표로 묶은 값만 가리고 식과 숫자, 줄 수는 그대로 둔다.
    expect(data.files["src/config.ts"]).toBe("const apiKey = [secret];\nexport const limit: number = 1700000000000;\nconst token = read(req);\n");
  });

  it("CLI의 분석·수정은 고른 파일만 받고, 서버로 올리는 설명은 가린다", async () => {
    const task = { id: TASK, title: "t", description: null, version: 1, work: { repositories: ["demo/web"], events: [], sources: [], missing: [] } };
    const root = await realpath(await mkdtemp(join(tmpdir(), "work-test-")));
    try {
      await inRepository(root, async () => {
        await git("init", "-b", "main");
        await git("remote", "add", "origin", "https://github.com/demo/web.git");
        await writeFile(join(root, "page.ts"), "const page = 0;\n");
        await git("add", "page.ts");
        await git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "initial");
        const save = vi.fn(async () => undefined);
        const go = (action: string, args: string[], options: object = {}) => runDevelopment(task, action, [TASK, ...args], options, vi.fn(), save);
        await expect(go("analyze", [])).rejects.toThrow("대상 파일");
        await expect(go("analyze", ["../outside.ts"])).rejects.toThrow("대상 파일");
        await expect(go("edit", [".git/config"])).rejects.toThrow("대상 파일");
        await expect(go("analyze", ["page.ts"], { provider: "bash" })).rejects.toThrow("--provider");
        await expect(go("edit", ["page.ts"], { provider: "lmstudio", model: "m" })).rejects.toThrow("unknot/" + TASK);
        // 검증 기록의 설명도 같은 가림을 거쳐 올라간다.
        await go("verify", [process.execPath, "-e", "0"], { note: "통과 token=unk_abcdefghijklmnop 문의 kim@example.com" });
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: "verify", passed: true, note: "통과 token=[secret] 문의 [email]" }));
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ── 토큰을 보낼 주소 ──────────────────────────────────────────────────

describe("서버 주소 확인", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("HTTPS와 이 PC 안의 주소만 받는다", () => {
    for (const ok of ["https://unknot.example.com", "https://unknot.example.com/", "http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      expect(checkServer(ok)).toBe(ok.replace(/\/$/, ""));
    }
    for (const bad of ["http://unknot.example.com", "http://localhost.example.com", "http://127.0.0.1.example.com", "http://192.168.0.10:3000",
      "https://user:pw@unknot.example.com", "https://unknot.example.com/?next=x", "https://unknot.example.com/#x", "ftp://unknot.example.com", "unknot.example.com", ""]) {
      expect(() => checkServer(bad), bad).toThrow();
    }
  });

  it("로그인은 평문 HTTP 원격 주소에 토큰을 묻지도 보내지도 않는다", async () => {
    const config = await mkdtemp(join(tmpdir(), "unknot-config-"));
    vi.stubEnv("UNKNOT_CONFIG_DIR", config);
    vi.stubEnv("UNKNOT_KEYCHAIN", "off");
    vi.stubEnv("UNKNOT_SERVER", "");
    vi.stubEnv("UNKNOT_TOKEN", "");
    const prompt = vi.fn(async () => "unk_token");
    const fetch = vi.fn(async () => Response.json({ account: { name: "kim", role: "admin" }, token: { name: "t", scopes: [], expiresAt: "-" } }));
    const err: string[] = [];
    const io = { out: () => undefined, err: (text: string) => err.push(text), prompt, fetch };
    try {
      expect(await runCli(["login", "--server", "http://unknot.example.com"], io)).toBe(1);
      expect(await runCli(["whoami", "--server", "http://10.0.0.5:3000"], io)).toBe(1);
      expect(err.join()).toContain("HTTPS");
      expect(prompt).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(await runCli(["login", "--server", "http://localhost:3000/"], io)).toBe(0);
      expect(fetch).toHaveBeenCalledWith("http://localhost:3000/api/v1/ticket-options", expect.objectContaining({ redirect: "error" }));
      // work 명령의 실패는 "예상하지 못한 오류"가 아니라 사유와 요청 오류(1)로 끝난다.
      fetch.mockImplementation(async () => Response.json({ id: TASK, version: 1, work: { events: [], sources: [], repositories: [], missing: [] } }));
      err.length = 0;
      expect(await runCli(["work", "reconcile", TASK, "--confirm", "--server", "http://localhost:3000"], io), err.join()).toBe(1);
      expect(err.join()).toContain("필요한 값이 없습니다: --source");
      expect(err.join()).not.toContain("예상하지 못한");
    } finally {
      await rm(config, { recursive: true, force: true });
    }
  });

  it("로컬 MCP와 에이전트도 같은 검사를 지나며, 거절한 주소로는 연결하지 않는다", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("UNKNOT_REPO", "/tmp/project");
    vi.stubEnv("UNKNOT_TOKEN", "unk_token");
    try {
      for (const server of ["http://unknot.example.com", "https://user:pw@unknot.example.com", "http://localhost.example.com:3000"]) {
        vi.stubEnv("UNKNOT_SERVER", server);
        await expect(connectWorkspace()).rejects.toThrow("HTTPS");
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(process.env.UNKNOT_TOKEN).toBe("unk_token");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("작업의 PR은 같은 저장소의 작업 전용 브랜치에서 연 것만 인정한다", () => {
  const review = { sha: "a".repeat(40), base: "b".repeat(40), merged: true, closed: true, approved: true, checksOk: true, reviews: [] };
  expect(taskBranch(TASK)).toBe("unknot/" + TASK);
  expect(ownPull({ ...review, branch: "unknot/" + TASK, fork: false }, TASK)).toBe(true);
  expect(ownPull({ ...review, branch: "unknot/" + JOB, fork: false }, TASK)).toBe(false);
  expect(ownPull({ ...review, branch: "unknot/" + TASK, fork: true }, TASK)).toBe(false);
  expect(ownPull({ ...review, branch: "unknot/" + TASK }, TASK)).toBe(false);
  expect(ownPull(review, TASK)).toBe(false);
});

it("git·gh 실패는 도구가 알려 준 원인 한 줄을 전하고, QA 계획은 형식이 맞을 때만 받는다", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "git-test-")));
  try {
    await inRepository(root, async () => {
      await git("init", "-b", "main");
      await expect(git("rev-parse", "--verify", "missing-branch")).rejects.toThrow(/^git rev-parse 실패: fatal: .+/);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const scenario = { path: "/list", selector: "h1", text: "목록" };
  const plan = { before: "http://localhost:3001", after: "http://localhost:3002", change: scenario, regression: [scenario] };
  expect(planSchema.safeParse(plan).success).toBe(true);
  for (const bad of [{ ...plan, regression: [] }, { ...plan, before: "file:///etc/passwd" }, { ...plan, after: "javascript:alert(1)" },
    { ...plan, change: { ...scenario, text: " " } }, { ...plan, change: { ...scenario, steps: [{ selector: "a", run: "x" }] } }, { ...plan, extra: true }, { change: scenario }]) {
    expect(planSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

it("장치 ID는 서버·저장소·토큰이 같으면 다시 시작해도 같고, 토큰이 바뀌면 새로 만든다", async () => {
  const config = await mkdtemp(join(tmpdir(), "unknot-config-"));
  vi.stubEnv("UNKNOT_CONFIG_DIR", config);
  try {
    const first = deviceIdFor("https://unknot.example.com", "/repo/shop", "unk_one");
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(deviceIdFor("https://unknot.example.com", "/repo/shop", "unk_one")).toBe(first);
    expect(deviceIdFor("https://unknot.example.com", "/repo/shop", "unk_two")).not.toBe(first);
    expect(deviceIdFor("https://unknot.example.com", "/repo/web", "unk_one")).not.toBe(first);
    const file = join(config, "agents.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).not.toMatch(/unk_|example\.com|shop/);
  } finally {
    vi.unstubAllEnvs();
    await rm(config, { recursive: true, force: true });
  }
});

it("AI CLI의 로그인 여부만 읽고, 알 수 없으면 비운다", async () => {
  const answer = (ok: boolean, text: string) => async () => ({ ok, text });
  expect(await loginState("codex", answer(true, "Logged in using ChatGPT"))).toBe(true);
  expect(await loginState("codex", answer(false, "Not logged in"))).toBe(false);
  expect(await loginState("codex", answer(false, "unknown command"))).toBeUndefined();
  expect(await loginState("claude", answer(true, '{"loggedIn":true,"email":"a@example.test"}'))).toBe(true);
  expect(await loginState("claude", answer(false, '{"loggedIn":false}'))).toBe(false);
  expect(await loginState("claude", answer(false, "error"))).toBeUndefined();
  expect(await loginState("gemini", answer(true, ""))).toBeUndefined();
});
