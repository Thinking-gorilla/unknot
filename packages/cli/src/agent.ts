#!/usr/bin/env node
import { hostname } from "node:os";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { createLoop, type Running, type SyncResult } from "./agent-loop.js";
import { PROTOCOL_VERSION, stagesFor, validateSpec, type Assignment, type Identity, type Report } from "./shared/protocol.js";
import { mask } from "./shared/mask.js";
import { discover, runAI } from "./local-ai.js";
import { investigate, placesFor } from "./investigate.js";
import { createExecutor, type Arguments } from "./local-mcp.js";
import { executionSignal, git } from "./engineering.js";
import { RemoteError } from "./errors.js";
import { inspect } from "./folders.js";
import { createPc, type Folder } from "./pc.js";
import { prompt } from "./prompt.js";
import { checkServer } from "./server-url.js";
import { loadToken, readConfig, readFolders, saveToken, writeConfig, writeFolders } from "./store.js";
import { connectServer } from "./workspace.js";
import type { Task } from "./work.js";

type Remote = Awaited<ReturnType<typeof connectServer>>["remote"];

/** 폴더 하나에서 작업을 받아 실행한다. 폴더와 정보는 등록이 바뀌면 함께 바뀐다. */
function openFolder(current: () => Folder, identityNow: () => Identity, related: () => { repo: string; cwd: string }[], plan: string | undefined, remote: Remote) {
  const execute = createExecutor({ get root() { return current().path; }, get verify() { return current().verify; }, plan }, remote);
  const sync = async (report?: Report) => await remote("sync_local_agent",
    { deviceId: current().deviceId, info: identityNow(), report, protocol: PROTOCOL_VERSION }) as SyncResult;

  /** 받은 요청을 이 PC에서 실행한다. 결과와 변경 목록은 가린 뒤 state에 담는다. */
  async function work(job: Assignment, { signal, log, state }: Running) {
    const { taskId, spec } = job;
    const { action } = spec;
    const output: string[] = [];
    const guard = { version: job.version, repo: current().repo! };
    try {
      await executionSignal.run(signal, async () => {
        if (stagesFor(action).length) {
          await execute(action, { taskId }, output, { ...guard, run: async (cwd, task, fullName, sha) => {
            if (["analyze", "flow"].includes(action) && await git("status", "--porcelain")) {
              throw Error("근거를 커밋에 연결하려면 변경 사항을 먼저 정리하세요.");
            }
            const save = async (work: object) => {
              const updated = await remote("update_task", { taskId, expectedVersion: guard.version, work }) as Task;
              guard.version = updated.version;
            };
            state.result = action === "investigate"
              ? (await investigate(spec.choices.investigate!, task, await placesFor(task, { repo: fullName, cwd, sha }, related(), log), signal, log, save)).slice(0, 18000)
              : await runAI(spec, cwd, task, fullName, sha, signal, log, save);
          } });
        } else {
          let args: Arguments = { taskId, confirm: true };
          if (action === "commit") args = { ...args, files: spec.paths, note: spec.note! };
          if (action === "preview") args = { taskId, base: spec.base! };
          if (action === "publish") args = { ...args, base: spec.base!, confirmation: spec.confirmation! };
          await execute(action, args, output, guard);
          if (action === "preview") state.confirmation = JSON.parse(output.pop()!).confirmation;
          state.result = mask(output.join("\n")).slice(0, 18000);
        }
        if (["edit", "flow", "status", "review"].includes(action)) {
          await execute("status", { taskId }, [], { ...guard, run: async () => {
            const changes = await git("status", "--short");
            state.result = [state.result, changes || "커밋되지 않은 변경 없음"].join("\n").slice(-18000);
            if (spec.includeDiff) {
              const diff = await git("--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", ...spec.paths);
              state.diff = mask(diff, "code").slice(0, 15000);
            }
          } });
        }
      });
    } catch (error) {
      // 실패하기 전까지의 출력은 결과로 남긴다(검증 기록, 게시 대상 등).
      if (output.length && state.result === undefined) state.result = mask(output.join("\n")).slice(0, 18000);
      throw error;
    }
  }

  const loop = createLoop({
    sync, work, validate: (spec) => validateSpec(spec, identityNow()),
    print: (text) => console.log(current().repo + " · " + text),
  });
  return { ...loop, fetch: async () => (await sync()).job };
}

/** 처음 켤 때 서버 주소와 토큰을 묻고 저장한다. 다음부터는 저장한 값을 쓴다. */
async function signIn(option?: string) {
  const ask = process.stdin.isTTY;
  let address = option ?? process.env.UNKNOT_SERVER ?? readConfig().server;
  if (!address && ask) address = (await prompt("Unknot 주소 (예: http://localhost:3000): ", false)).trim();
  if (!address) throw Error("서버 주소가 없습니다. --server 주소를 붙여 실행하세요.");
  const server = checkServer(address);
  let token: string | null = loadToken(server);
  delete process.env.UNKNOT_TOKEN;
  let typed = false;
  for (;;) {
    if (!token) {
      if (!ask) throw Error("저장한 토큰이 없습니다. 터미널에서 실행해 토큰을 입력하세요.");
      console.log("웹의 내 계정 → 개인 토큰에서 프로젝트 읽기·쓰기와 MCP 사용을 허용한 토큰을 만들어 붙여 넣으세요.");
      token = (await prompt("개인 토큰(입력은 보이지 않습니다): ")).trim();
      typed = true;
      if (!token) throw Error("토큰을 입력하지 않았습니다.");
    }
    try {
      const connection = await connectServer(server, token);
      if (!connection.names.has("sync_local_pc")) throw Error("이 에이전트를 지원하지 않는 서버입니다. 서버를 먼저 업데이트하세요.");
      if (typed && saveToken(server, token) === "file") console.error("보안 저장소를 쓸 수 없어 토큰을 본인만 읽을 수 있는 설정 파일에 저장했습니다.");
      writeConfig({ ...readConfig(), server });
      return { server, ...connection };
    } catch (error) {
      if (!ask || !(error instanceof RemoteError) || error.detail.status !== 401) throw error;
      console.error("토큰이 맞지 않거나 만료됐습니다.");
      token = null;
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: { server: { type: "string" }, add: { type: "string", multiple: true } } });
  const plan = process.env.UNKNOT_QA_PLAN;
  if (plan && !isAbsolute(plan)) throw Error("UNKNOT_QA_PLAN에 절대 경로를 넣으세요.");
  const { server, remote, client, deviceId } = await signIn(values.server);
  const pcId = deviceId("pc");
  const pc = await createPc({
    name: (process.env.UNKNOT_DEVICE_NAME || hostname()).trim().slice(0, 100), qa: !!plan, tools: await discover(), discover,
    deviceId, saved: readFolders(server), save: (folders) => writeFolders(server, folders),
    sync: async (body) => await remote("sync_local_pc", { ...body, pcId, protocol: PROTOCOL_VERSION }) as never,
    open: (current, identityNow) => openFolder(current, identityNow,
      () => pc.info().folders.flatMap(({ path, repo, error }) => repo && !error && path !== current().path ? [{ repo, cwd: path }] : []), plan, remote),
  });
  // 터미널에서 직접 적은 경로는 이 PC의 사용자가 고른 것이다.
  if (values.add?.length) await pc.add(await Promise.all(values.add.map(async (path) => ({ path: (await inspect(path)).path, verify: null }))));
  let asked = false;
  const end = () => {
    // 두 번째 신호는 기다리지 않고 끝낸다(되돌릴 수 없는 동작이 끝나기를 기다리는 중일 수 있다).
    if (asked) process.exit(130);
    asked = true;
    pc.stop();
  };
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  const { name, folders, tools } = pc.info();
  console.log("Unknot Local Agent · " + name + " · " + server + " · " + (tools.map((tool) => tool.provider).join(", ") || "AI 도구 없음"));
  for (const { path, repo, error } of folders) console.log("  " + (repo ?? "사용할 수 없음") + " · " + path + (error ? " · " + error : ""));
  if (!folders.length) console.log("등록한 폴더가 없습니다. 웹의 프로젝트 → 연동 → 내 PC의 저장소 폴더에서 폴더에서 찾기를 누르세요.");
  console.log("이 창을 열어 두세요. 종료는 Ctrl+C입니다.");
  try {
    if (await pc.start() === "outdated") process.exitCode = 1;
  } finally {
    await remote("sync_local_pc", { pcId, info: pc.info(), disconnect: true, protocol: PROTOCOL_VERSION }).catch(() => undefined);
    await client.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "로컬 에이전트 시작 실패");
  process.exitCode = 1;
});
