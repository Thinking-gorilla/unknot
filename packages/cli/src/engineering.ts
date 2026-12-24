import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const context = new AsyncLocalStorage<string>();
export const executionSignal = new AsyncLocalStorage<AbortSignal>();

/** MCP 요청마다 경로를 격리한다. 전역 작업 폴더를 바꾸지 않는다. */
export function inRepository<T>(cwd: string, run: () => Promise<T>) {
  return context.run(cwd, run);
}

/** 지금 요청의 작업 폴더. 격리된 요청이 아니면 명령을 실행한 폴더다. */
export const workingDirectory = () => context.getStore() ?? process.cwd();

const exec = promisify(execFile);
/** git·gh 실행. 실패하면 명령 줄 대신 도구가 알려 준 원인(stderr의 마지막 줄)을 전한다. */
async function execute(command: string, args: string[], options = {}) {
  try {
    return await exec(command, args, { ...options, cwd: context.getStore(), encoding: "utf8" });
  } catch (error) {
    const detail = error as { stderr?: string; code?: string | number };
    const reason = String(detail.stderr ?? "").trim().split("\n").filter(Boolean).at(-1);
    throw Error(detail.code === "ENOENT" ? command + " 명령을 찾을 수 없습니다. 설치와 PATH를 확인하세요."
      : command + " " + (args.find((arg) => !arg.startsWith("-")) ?? "") + " 실패" + (reason ? ": " + reason.slice(0, 300) : ""), { cause: error });
  }
}
export const git = async (...args: string[]) => (await execute("git", args, { maxBuffer: 8_000_000 })).stdout.trim();
export const revision = () => git("rev-parse", "HEAD");

/** GitHub 원격 주소에서 조직/저장소 이름을 읽는다. 다른 주소면 undefined다. */
export const githubName = (url: string) =>
  url.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1];

export async function repositoryName() {
  const name = githubName(await git("remote", "get-url", "origin"));
  if (!name) throw Error("GitHub origin을 확인하세요.");
  return name;
}

export async function localRepository(allowed: string[]) {
  const name = await repositoryName();
  const repo = allowed.find((fullName) => fullName.toLowerCase() === name.toLowerCase());
  if (!repo) throw Error("현재 Git origin과 연결된 프로젝트 저장소가 없습니다.");
  return repo;
}

export async function clean() {
  if (await git("status", "--porcelain")) throw Error("커밋되지 않은 변경 사항이 있습니다.");
}

/** 로컬 실행기(MCP·에이전트)가 검증 명령을 기다리는 최대 시간. 터미널에서 직접 실행할 때는 제한하지 않는다. */
export const VERIFY_TIMEOUT_MS = 30 * 60_000;

/** 검증 명령 실행. 사용자가 정한 명령이므로 환경은 그대로 두고 이 도구가 쓰는 토큰만 뺀다. */
export async function runLocal(command: string, args: string[], input?: string) {
  const env = { ...process.env };
  for (const variable of Object.keys(env)) {
    if (/^(?:UNKNOT_|JIRA_TOKEN$|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITHUB_ENTERPRISE_TOKEN$)/.test(variable)) delete env[variable];
  }
  return new Promise<boolean>((resolve, reject) => {
    const cwd = context.getStore();
    // MCP의 표준 출력에는 JSON-RPC 프레임만 쓴다.
    const outer = executionSignal.getStore();
    // 실행기 안에서는 끝나지 않는 명령(감시 모드 등)이 다음 요청을 막지 않게 제한 시간을 둔다.
    const signal = cwd ? AbortSignal.any([...(outer ? [outer] : []), AbortSignal.timeout(VERIFY_TIMEOUT_MS)]) : outer;
    signal?.throwIfAborted();
    const group = !!signal && process.platform !== "win32";
    const child = spawn(command, args, { env, cwd, detached: group, stdio: [input ? "pipe" : "ignore", cwd ? "ignore" : "inherit", cwd ? "ignore" : "inherit"] });
    const abort = () => {
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGTERM");
        else child.kill();
      } catch { /* 이미 종료 */ }
    };
    signal?.addEventListener("abort", abort, { once: true });
    child.once("close", () => signal?.removeEventListener("abort", abort));
    child.on("error", reject);
    child.on("close", (code) => resolve(code === 0));
    if (input) {
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    }
  });
}

/** 이 커밋에서 글자 그대로 찾아 파일별 일치 줄 수를 센다. 대소문자는 구분하지 않는다. */
export async function grepCounts(term: string, sha: string) {
  const { stdout } = await execute("git", ["-c", "core.quotepath=off", "grep", "-c", "-I", "-i", "-F", "-e", term, sha, "--"], { maxBuffer: 20_000_000 })
    .catch((error: Error) => {
      // 찾은 것이 없으면 git grep은 1로 끝난다.
      if ((error.cause as { code?: number } | undefined)?.code === 1) return { stdout: "" };
      throw error;
    });
  return stdout.split("\n").flatMap((line) => {
    const found = line.match(/^[0-9a-f]{40}:(.+):(\d+)$/);
    return found ? [{ path: found[1], count: Number(found[2]) }] : [];
  });
}
/** 이 커밋의 파일 내용. 앞뒤 공백을 지우지 않아 줄 번호가 맞는다. */
export const fileAt = async (path: string, sha: string) =>
  (await execute("git", ["show", sha + ":" + path], { maxBuffer: 8_000_000 })).stdout as string;

export async function verifiedFiles(report: string, sha: string) {
  const files = new Set<string>();
  const refs = report.matchAll(/^([\w.\-/가-힣()[\]@ ]{1,470}):(\d+)\s*$/gm);
  for (const [, file, line] of refs) {
    if (file.startsWith("/") || file.split("/").includes("..")) continue;
    const source = await execute("git", ["show", sha + ":" + file], { maxBuffer: 8_000_000 })
      .then(({ stdout }) => stdout.replace(/\n$/, "")).catch(() => null);
    if (source && Number(line) > 0 && Number(line) <= source.split("\n").length) files.add(file + ":" + line);
    if (files.size === 30) break;
  }
  if (!files.size) throw Error("해당 커밋에서 파일과 줄 번호를 확인할 수 없습니다. 분석을 다시 실행하세요.");
  return [...files];
}

export async function draftPull(repo: string, branch: string, base: string, title: string, taskId: string, sha: string) {
  await git("check-ref-format", "--branch", base);
  const remote = await git("remote", "get-url", "--push", "origin");
  if (remote !== await git("remote", "get-url", "origin")) throw Error("origin 게시 대상이 다릅니다.");
  await git("push", "origin", sha + ":refs/heads/" + branch);
  const result = await execute("gh", ["pr", "list", "--repo", repo, "--head", branch, "--base", base, "--json", "number"]);
  const existing = JSON.parse(result.stdout) as { number: number }[];
  if (existing.length) return existing[0].number;
  const { stdout } = await execute("gh", ["pr", "create", "--repo", repo, "--draft", "--head", branch,
    "--base", base, "--title", title, "--body", "Unknot 작업 " + taskId]);
  const number = Number(stdout.trim().split("/").pop());
  if (!Number.isInteger(number) || number <= 0) throw Error("GitHub에서 PR 번호를 확인하세요.");
  return number;
}
