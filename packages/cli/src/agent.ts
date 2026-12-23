#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { realpath } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { canStop, actions, identity, specSchema, stagesFor, validateSpec, type Assignment, type Report } from "./agent-protocol.js";
import { discover, runAI, scrub } from "./local-ai.js";
import { createExecutor, type Arguments } from "./local-mcp.js";
import { executionSignal, git, inRepository, repositoryName } from "./engineering.js";
import { connectWorkspace } from "./workspace.js";
import type { Task } from "./work.js";

const assignment = z.strictObject({ id: z.uuid(), taskId: z.uuid(), version: z.number().int().positive(), spec: specSchema });

async function main() {
  const { config, remote, names, client } = await connectWorkspace();
  if (!names.has("sync_local_agent")) throw Error("에이전트가 지원되는 서버와 개인 MCP 토큰을 확인하세요.");
  const deviceId = randomUUID();
  const root = await realpath(config.root);
  const repo = await inRepository(root, async () => {
    if (await git("rev-parse", "--show-toplevel") !== root) throw Error("UNKNOT_REPO에 Git 저장소 루트 경로를 지정하세요.");
    return repositoryName();
  });
  const info = identity.parse({ name: process.env.UNKNOT_DEVICE_NAME || hostname(), repo, path: root,
    tools: await discover(), verify: !!config.verify, qa: !!config.plan });
  const execute = createExecutor(config, remote);
  let refresh = Date.now();
  let shutdown = false;
  let controller: AbortController | undefined;
  const end = () => { shutdown = true; controller?.abort(); };
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  async function sync(report?: Report) {
    return await remote("sync_local_agent", { deviceId, info, report }) as { job?: Assignment; stop?: boolean };
  }
  async function run(job: Assignment) {
    const { taskId, spec } = job;
    const { action } = spec;
    validateSpec(spec, info);
    const state: Report = { jobId: job.id, log: "" };
    const log = (msg: string) => {
      console.log(msg);
      state.log = (state.log + new Date().toLocaleTimeString("ko-KR") + "  " + msg + "\n").slice(-5000);
    };
    const cancel = new AbortController();
    controller = cancel;
    const { signal } = cancel;
    let ping: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (ping) return;
      ping = sync({ jobId: job.id, log: state.log }).then((value) => {
        if (value.stop && canStop(action)) cancel.abort();
      }).catch(() => cancel.abort()).finally(() => { ping = undefined; });
    }, 2500);
    const output: string[] = [];
    try {
      log(actions[action] + " 시작");
      const guard = { version: job.version, repo: info.repo };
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
          state.result = scrub(output.join("\n")).slice(0, 18000);
        }
        if (["edit", "flow", "status", "review"].includes(action)) {
          await execute("status", { taskId }, [], { ...guard, run: async () => {
            const changes = await git("status", "--short");
            state.result = [state.result, changes || "커밋되지 않은 변경 없음"].join("\n").slice(-18000);
            if (spec.includeDiff) {
              const diff = await git("--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", ...spec.paths);
              state.diff = scrub(diff).slice(0, 15000);
            }
          } });
        }
      });
      signal.throwIfAborted();
      state.finish = "success";
      log("완료");
    } catch (error) {
      state.finish = signal.aborted ? "cancelled" : "failed";
      const reason = error instanceof Error ? scrub(error.message.split("\n")[0]).slice(0, 240) : "실행 실패";
      log(signal.aborted ? "실행을 중지했습니다. 적용된 변경은 작업 폴더에 남습니다." : reason);
      if (output.length) state.result = scrub(output.join("\n")).slice(0, 18000);
    } finally {
      clearInterval(timer);
      await ping;
      controller = undefined;
    }
    await sync(state);
  }
  console.log("Unknot Local Agent · " + info.name + " · " + info.repo + " · " + info.tools.map((t) => t.provider).join(", "));
  try {
    while (!shutdown) {
      try {
        if (Date.now() - refresh > 60000) { info.tools = await discover(); refresh = Date.now(); }
        const response = await sync();
        if (response.job && !shutdown) await run(assignment.parse(response.job));
      } catch (error) {
        console.error(error instanceof Error ? error.message.slice(0, 250) : "연결 실패");
        await sleep(5000);
      }
      if (!shutdown) await sleep(2500);
    }
  } finally {
    await remote("sync_local_agent", { deviceId, info, disconnect: true }).catch(() => undefined);
    await client.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "로컬 에이전트 시작 실패");
  process.exitCode = 1;
});
