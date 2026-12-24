#!/usr/bin/env node
import { hostname } from "node:os";
import { realpath } from "node:fs/promises";
import { createLoop, type Running, type SyncResult } from "./agent-loop.js";
import { identity, PROTOCOL_VERSION, stagesFor, validateSpec, type Assignment, type Report } from "./shared/protocol.js";
import { mask } from "./shared/mask.js";
import { discover, runAI } from "./local-ai.js";
import { createExecutor, type Arguments } from "./local-mcp.js";
import { executionSignal, git, inRepository, repositoryName } from "./engineering.js";
import { connectWorkspace } from "./workspace.js";
import type { Task } from "./work.js";

async function main() {
  const { config, remote, names, client, deviceId: device } = await connectWorkspace();
  if (!names.has("sync_local_agent")) throw Error("에이전트가 지원되는 서버와 개인 MCP 토큰을 확인하세요.");
  const root = await realpath(config.root);
  const deviceId = device();
  const repo = await inRepository(root, async () => {
    if (await git("rev-parse", "--show-toplevel") !== root) throw Error("UNKNOT_REPO에 Git 저장소 루트 경로를 지정하세요.");
    return repositoryName();
  });
  const info = identity.parse({ name: process.env.UNKNOT_DEVICE_NAME || hostname(), repo, path: root,
    tools: await discover(), verify: !!config.verify, qa: !!config.plan });
  const execute = createExecutor(config, remote);
  let refreshed = Date.now();

  /** 받은 요청을 이 PC에서 실행한다. 결과와 변경 목록은 가린 뒤 state에 담는다. */
  async function work(job: Assignment, { signal, log, state }: Running) {
    const { taskId, spec } = job;
    const { action } = spec;
    const output: string[] = [];
    const guard = { version: job.version, repo: info.repo };
    try {
      await executionSignal.run(signal, async () => {
        if (stagesFor(action).length) {
          await execute(action, { taskId }, output, { ...guard, run: async (cwd, task, fullName, sha) => {
            if (["analyze", "flow"].includes(action) && await git("status", "--porcelain")) {
              throw Error("근거를 커밋에 연결하려면 변경 사항을 먼저 정리하세요.");
            }
            state.result = await runAI(spec, cwd, task, fullName, sha, signal, log, async (work) => {
              const updated = await remote("update_task", { taskId, expectedVersion: guard.version, work }) as Task;
              guard.version = updated.version;
            });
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
    sync: async (report?: Report) => await remote("sync_local_agent", { deviceId, info, report, protocol: PROTOCOL_VERSION }) as SyncResult,
    validate: (spec) => validateSpec(spec, info),
    work,
    print: (text) => console.log(text),
    refresh: async () => {
      if (Date.now() - refreshed <= 60_000) return;
      info.tools = await discover();
      refreshed = Date.now();
    },
  });
  let asked = false;
  const end = () => {
    // 두 번째 신호는 기다리지 않고 끝낸다(되돌릴 수 없는 동작이 끝나기를 기다리는 중일 수 있다).
    if (asked) process.exit(130);
    asked = true;
    loop.stop();
  };
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  console.log("Unknot Local Agent · " + info.name + " · " + info.repo + " · " + info.tools.map((t) => t.provider).join(", "));
  try {
    if (await loop.start() === "outdated") process.exitCode = 1;
  } finally {
    await remote("sync_local_agent", { deviceId, info, disconnect: true, protocol: PROTOCOL_VERSION }).catch(() => undefined);
    await client.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "로컬 에이전트 시작 실패");
  process.exitCode = 1;
});
