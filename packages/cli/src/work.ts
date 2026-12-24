import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import type { Api } from "./api.js";
import { clean, draftPull, executionSignal, git, localRepository, revision, runLocal, workingDirectory } from "./engineering.js";
import { runAI } from "./local-ai.js";
import { mask } from "./shared/mask.js";
import { choice, filePath, specSchema } from "./shared/protocol.js";
import { checkPostTarget, collectSource, postSource, searchJira, type Source } from "./work-sources.js";

type Options = {
  source?: string[]; project?: string; title?: string; note?: string; query?: string;
  confirm?: boolean; base?: string; plan?: string; output?: string; pr?: string; entry?: string;
  provider?: string; model?: string;
};
type Entry = {
  id: string; createdAt: string;
  action: { kind: string; sha?: string; repo?: string; minutes?: number; note?: string; passed?: boolean; entry?: string; url?: string };
  review?: { base: string; sha: string };
};
export type Task = {
  id: string; title: string; description: string | null; version: number;
  work: { repositories: string[]; events: Entry[]; sources: Source[]; missing: string[] };
};

function required(value: string | undefined, label: string) {
  if (!value?.trim()) throw Error("필요한 값이 없습니다: " + label);
  return value;
}
const commit = /^[0-9a-f]{40}$/;

export async function runWork(api: Api, action: string, args: string[], options: Options, out: (text: string) => void) {
  if (action === "search") {
    const issues = await searchJira(options.query ?? "assignee = currentUser() AND resolution = Unresolved");
    out(JSON.stringify(issues, null, 2));
    return;
  }
  if (action === "collect") {
    const projectId = required(options.project, "--project");
    if (!options.source?.length) throw Error("--source에 원본 이슈 주소를 입력하세요.");
    const sources = [];
    for (const url of options.source) sources.push(await collectSource(url));
    const title = options.title ?? sources[0].title.slice(0, 200);
    const hash = createHash("sha256").update(JSON.stringify({ projectId, sources, title })).digest("hex");
    const result = await api.call<{ id: string }>("POST", "/projects/{projectId}/tasks", {
      params: { projectId }, body: { title, sources }, headers: { "idempotency-key": "collect-" + hash },
    });
    out(result.body.id);
    return;
  }

  const taskId = required(args[0], "작업 ID");
  const params = { taskId };
  let task = (await api.call<Task>("GET", "/tasks/{taskId}", { params })).body;
  const save = async (work: object) => {
    task = (await api.call<Task>("PATCH", "/tasks/{taskId}", { params, body: { expectedVersion: task.version, work } })).body;
    out(task.work.missing.join("\n") || "기록했습니다.");
  };
  const events = [...task.work.events].reverse();
  if (action === "show") {
    out(JSON.stringify(task, null, 2));
    return;
  }
  if (action === "reconcile") {
    const url = required(options.source?.[0], "--source");
    const entry = required(options.entry, "--entry");
    if (!options.confirm) throw Error("원격 기록 확인 후 --confirm을 추가하세요.");
    const id = required(args[1], "원격 등록 ID 또는 not-sent");
    return save(id === "not-sent" ? { kind: "not_sent", url, entry } : { kind: "posted", url, entry, remoteId: id });
  }
  if (action === "post") {
    const url = required(options.source?.[0], "--source");
    const entry = events.find((e) => e.id === options.entry);
    if (!entry || !["log", "solution"].includes(entry.action.kind) || !task.work.sources.some((s) => s.url === url)) {
      throw Error("작업에 등록된 원본 주소와 공수 또는 해결 기록 ID가 필요합니다.");
    }
    if (entry.action.minutes && url.startsWith("https://github.com/")) throw Error("공수는 Jira로 전송하세요.");
    const note = required(entry.action.note, "공유 내용");
    out([url, entry.action.minutes ? entry.action.minutes + "분" : "댓글", note].join("\n"));
    if (!options.confirm) return out("외부에 게시하려면 내용을 확인하고 --confirm을 추가하세요.");
    checkPostTarget(url);
    const request = { url, entry: entry.id };
    await save({ kind: "sending", ...request });
    try {
      const remoteId = await postSource(url, note, entry.action.minutes, entry.createdAt);
      out("외부 등록 ID " + remoteId);
      await save({ kind: "posted", ...request, remoteId });
    } catch (error) {
      out("원격 기록을 확인한 후 아래 명령의 REMOTE_ID를 외부 기록 ID 또는 not-sent로 바꾸세요.");
      out("unknot work reconcile " + taskId + " REMOTE_ID --source " + url + " --entry " + entry.id + " --confirm");
      throw error;
    }
    return;
  }

  return runDevelopment(task, action, args, options, out, save);
}

export async function runDevelopment(task: Task, action: string, args: string[], options: Options,
  out: (text: string) => void, upload: (work: object) => Promise<void>) {
  // 서버로 올리는 설명은 모두 같은 가림 함수를 거친다.
  const save = (work: object) => upload("note" in work && typeof work.note === "string"
    ? { ...work, note: mask(work.note).slice(0, 6000) } : work);
  const events = [...task.work.events].reverse();
  const repo = await localRepository(task.work.repositories);
  const branch = "unknot/" + task.id;
  const sha = await revision();
  const local = events.filter((event) => event.action.repo === repo);
  if (action === "prepare") {
    const destination = resolve(required(options.output, "--output"));
    await git("worktree", "add", "-b", branch, destination, sha);
    return out(destination);
  }
  if (action === "analyze" || action === "edit") {
    // AI 도구가 저장소를 직접 읽거나 고치지 않는다. 고른 추적 파일만 프롬프트로 보내고, 수정은 이 명령이 원문 일치 교체로 적용한다.
    const picked = z.array(filePath).min(1).max(8).safeParse(args.slice(1));
    const tool = choice.safeParse({ provider: options.provider ?? "codex", model: options.model ?? "" });
    if (!picked.success) throw Error("대상 파일을 1~8개 지정하세요. 저장소 루트 기준 경로만 쓸 수 있습니다.");
    if (!tool.success) throw Error("--provider(codex, claude, gemini, ollama, lmstudio)와 --model을 확인하세요.");
    const cwd = await git("rev-parse", "--show-toplevel");
    if (await realpath(workingDirectory()) !== cwd) throw Error("저장소 루트에서 실행하세요.");
    if (action === "edit" && await git("branch", "--show-current") !== branch) throw Error("work prepare로 만든 " + branch + " 브랜치에서 실행하세요.");
    await clean();
    const spec = specSchema.parse({ action, paths: picked.data, choices: { [action]: tool.data } });
    const signal = executionSignal.getStore() ?? new AbortController().signal;
    const result = await runAI(spec, cwd, task, repo, sha, signal, out, save);
    if (action === "analyze") return;
    out(result.trim());
    return out(await git("status", "--short"));
  }
  if (action === "review") return save({ kind: "review", repo, number: Number(required(options.pr, "--pr")) });
  if (action === "qa") {
    const review = local.find((event) => event.review)?.review;
    if (!review) throw Error("먼저 PR을 조회하세요.");
    // 서버가 준 커밋 값은 폴더 이름과 화면 확인에 쓰인다. 40자리 커밋만 받는다.
    if (!commit.test(review.sha) || !commit.test(review.base)) throw Error("PR 커밋 정보를 확인할 수 없습니다. work review로 다시 조회하세요.");
    const { browserQa } = await import("./browser-qa.js");
    const directory = resolve(options.output ?? resolve(homedir(), ".unknot", "qa"), task.id, review.sha, String(Date.now()));
    const plan = required(options.plan, "--plan");
    let results;
    try {
      results = await browserQa(plan, directory, review.base, review.sha);
    } catch (error) {
      await save({ kind: "qa", repo, sha: review.sha, before: review.base, reproduced: false, fixed: false, regression: false,
        note: "브라우저 시험을 끝내지 못했습니다. 로컬 실행 로그를 확인하세요." });
      throw error;
    }
    out(directory);
    await save({ kind: "qa", repo, sha: review.sha, before: review.base, ...results });
    if (!results.fixed || !results.reproduced || !results.regression) throw Error(results.note);
    return;
  }
  if (action === "verify") {
    await clean();
    const test = required(args[1], "검증 명령");
    const passed = await runLocal(test, args.slice(2));
    try {
      await clean();
      if (await revision() !== sha) throw Error("검증 중 커밋이 변경됐습니다.");
    } catch (error) {
      await save({ kind: "verify", repo, sha, passed: false, note: "검증 도중 작업 트리 또는 커밋이 변경됐습니다." });
      throw error;
    }
    await save({ kind: "verify", repo, sha, passed, note: options.note ?? test });
    if (!passed) throw Error("코드 검증 실패");
    return;
  }
  if (await git("branch", "--show-current") !== branch) throw Error("work prepare로 만든 " + branch + " 브랜치에서 실행하세요.");
  if (action === "commit") {
    const paths = args.slice(1);
    if (!paths.length) throw Error("커밋할 파일을 지정하세요.");
    const note = required(options.note, "--note");
    await git("--literal-pathspecs", "add", "--", ...paths);
    await git("--literal-pathspecs", "commit", "-m", note, "--only", "--", ...paths);
    return save({ kind: "change", repo, sha: await revision(), note });
  }
  if (action === "publish") {
    await clean();
    const verified = local.find((e) => e.action.kind === "verify");
    if (!verified?.action.passed || verified.action.sha !== sha) throw Error("현재 커밋의 검증 통과 기록이 필요합니다.");
    const base = required(options.base, "--base");
    const title = options.title ?? task.title;
    out([repo, branch + " → " + base, title, sha].join("\n"));
    if (!options.confirm) return out("Push와 Draft PR 생성을 실행하려면 --confirm을 추가하세요.");
    const number = await draftPull(repo, branch, base, title, task.id, sha);
    out("https://github.com/" + repo + "/pull/" + number);
    return save({ kind: "review", repo, number });
  }
  throw Error("work 명령을 확인하세요.");
}
