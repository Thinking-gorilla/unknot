import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, opendir, readFile, realpath } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { git, githubName, inRepository } from "./engineering.js";
import type { FoundFolder } from "./shared/protocol.js";

/**
 * 저장소 폴더 찾기(코드·상태 정의서 21.4). 폴더를 고르는 곳은 이 PC다. 웹이 보낸 경로를 그대로 믿지 않는다.
 * 찾을 때는 저장소의 코드나 스크립트를 실행하지 않고, 폴더 이름과 정해진 파일만 본다.
 */
const exec = promisify(execFile);
const LIMITS = { depth: 2, entries: 500, repositories: 60 };
const SKIP = new Set(["node_modules", "vendor", "target", "build", "dist", "out", "coverage", "Library", "Applications"]);
const SCRIPTS = ["typecheck", "type-check", "lint", "test", "build"];

const exists = (...parts: string[]) => existsSync(join(...parts));

/** 이 폴더에서 고를 수 있는 검증 명령. 웹은 이 가운데서만 고른다. */
export async function commandsFor(path: string): Promise<string[][]> {
  const source = await readFile(join(path, "package.json"), "utf8").catch(() => null);
  if (source !== null) {
    let pkg: { packageManager?: unknown; scripts?: Record<string, unknown> };
    try { pkg = JSON.parse(source) ?? {}; } catch { return []; }
    const manager = String(pkg.packageManager ?? "").match(/^(pnpm|npm|yarn)@/)?.[1]
      ?? (exists(path, "pnpm-lock.yaml") ? "pnpm" : exists(path, "yarn.lock") ? "yarn" : "npm");
    return SCRIPTS.filter((name) => typeof pkg.scripts?.[name] === "string" && !(pkg.scripts[name] as string).includes("no test specified"))
      .map((name) => [manager, "run", name]);
  }
  if (exists(path, "build.gradle") || exists(path, "build.gradle.kts")) {
    const gradle = exists(path, "gradlew") ? "./gradlew" : "gradle";
    return [[gradle, "classes"], [gradle, "test"]];
  }
  if (exists(path, "pom.xml")) {
    const maven = exists(path, "mvnw") ? "./mvnw" : "mvn";
    return [[maven, "compile"], [maven, "test"]];
  }
  return [];
}
export const commandText = (argv: string[]) => argv.join(" ");

/** 저장소의 맨 위 폴더인지 확인하고 GitHub 이름을 읽는다. */
export async function inspect(path: string): Promise<{ path: string; repo: string }> {
  const root = await realpath(path).catch(() => { throw Error("폴더가 없습니다. 옮겼다면 다시 찾아 등록하세요."); });
  if (!(await lstat(join(root, ".git")).catch(() => null))?.isDirectory()) throw Error("Git 저장소의 맨 위 폴더가 아닙니다.");
  const url = await inRepository(root, () => git("config", "--file", join(root, ".git", "config"), "--get", "remote.origin.url")).catch(() => "");
  const repo = githubName(url);
  if (!repo) throw Error("GitHub origin이 없습니다.");
  return { path: root, repo };
}

/** 고른 폴더와 두 단계 아래까지에서 저장소를 찾는다. */
export async function search(start: string) {
  const root = await realpath(start);
  if (dirname(root) === root || root === await realpath(homedir())) throw Error("범위가 너무 넓습니다. 프로젝트가 들어 있는 폴더를 고르세요.");
  const found: FoundFolder[] = [];
  let skipped = 0, entries = 0, limited = false;
  const queue = [{ path: root, depth: 0 }];
  search: for (let next = queue.shift(); next; next = queue.shift()) {
    const { path, depth } = next;
    if (exists(path, ".git")) {
      try {
        const place = await inspect(path);
        found.push({ ...place, commands: (await commandsFor(place.path)).map(commandText) });
      } catch { skipped++; }
      if (found.length >= LIMITS.repositories) { limited = true; break; }
      continue;
    }
    if (depth === LIMITS.depth) continue;
    const directory = await opendir(path).catch(() => null);
    if (!directory) { skipped++; continue; }
    for await (const entry of directory) {
      if (++entries > LIMITS.entries) { limited = true; break search; }
      // 심볼릭 링크는 isDirectory()가 거짓이라 따라가지 않는다.
      if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP.has(entry.name)) queue.push({ path: join(path, entry.name), depth: depth + 1 });
    }
  }
  return { found: found.sort((a, b) => a.path.localeCompare(b.path)), skipped, limited };
}

/** 이 PC에 폴더 선택 창을 띄운다. 사용자가 취소하면 null이다. */
export async function chooseFolder(signal: AbortSignal): Promise<string | null> {
  const title = "Unknot에 등록할 저장소 폴더 또는 상위 폴더를 고르세요";
  const os = platform();
  const [command, args] = os === "darwin"
    ? ["osascript", ["-e", "activate", "-e", `POSIX path of (choose folder with prompt "${title}")`]] as const
    : ["zenity", ["--file-selection", "--directory", "--title=" + title]] as const;
  if (os !== "darwin" && os !== "linux") throw Error("이 운영체제에서는 폴더 선택 창을 띄울 수 없습니다. 터미널에서 --add 폴더경로로 등록하세요.");
  try {
    const { stdout } = await exec(command, [...args], { signal, encoding: "utf8" });
    return stdout.replace(/\n$/, "") || null;
  } catch (error) {
    signal.throwIfAborted();
    const { code, stderr } = error as { code?: number | string; stderr?: string };
    if (code === 1 && (os === "linux" || stderr?.includes("-128"))) return null;
    throw Error("폴더 선택 창을 띄울 수 없습니다. 터미널에서 --add 폴더경로로 등록하세요.");
  }
}
