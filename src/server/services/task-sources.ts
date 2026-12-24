import { z } from "zod";
import { JiraError } from "../../../packages/cli/src/shared/jira";
import { sourceUrl } from "@/lib/task-work";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { ApiError, fail, invalid, logError } from "../http/errors";
import { GitHubError } from "../integrations/github";
import { keyedHash } from "../security/keys";
import { activeLinks, canWriteProject, usableRepo } from "./development";
import { findProject, getTask, updateTask } from "./projects";
import { jiraFailure, jiraOfActor } from "./jira-accounts";
import { jiraKeysOf } from "./service-connections";

/** 이 프로젝트에 허용한 Jira를 요청한 사람의 계정으로 연다. */
export async function jiraFor(app: App, actor: Actor, project: { publicId: string; jiraKeys: string[] }) {
  const { keys } = jiraKeysOf(app, project);
  if (!keys.length) throw fail("JIRA_NOT_CONFIGURED");
  const jira = await jiraOfActor(app, actor);
  function allowed(url: string) {
    try { return keys.includes(jira.keyOf(url).split("-")[0]); }
    catch { return false; }
  }
  return { jira, keys, allowed };
}

async function githubFor(app: App, projectId: number, name: string) {
  if (!app.github) throw fail("GITHUB_NOT_CONFIGURED");
  const link = (await activeLinks(app.db, projectId)).find(({ repo }) => repo.fullName.toLowerCase() === name.toLowerCase());
  const target = await usableRepo(app.db, link?.repo.id ?? null);
  if (!target) throw fail("REPOSITORY_NOT_USABLE");
  return { client: app.github, installation: target.installation.installationId, repo: target.repo.fullName };
}

export async function searchSources(app: App, actor: Actor, projectId: string, repo?: string, query?: string) {
  const project = await findProject(app.db, actor, projectId);
  const term = query?.toLowerCase() ?? "";
  if (repo) {
    const gh = await githubFor(app, project.id, repo);
    const items = await gh.client.listIssues(gh.installation, gh.repo, { limit: 100 })
      .catch(() => { throw fail("ISSUE_LOOKUP_FAILED"); });
    return items.map(({ title, number }) => ({ title, url: "https://github.com/" + gh.repo + "/issues/" + number }))
      .filter((item) => (item.title + " " + item.url).toLowerCase().includes(term));
  }
  const { keys, jira, allowed } = await jiraFor(app, actor, project);
  const items = await jira.search("project in (" + keys.join(",") + ") AND resolution = Unresolved ORDER BY updated DESC", 100)
    .catch((error) => { throw jiraFailure(error); });
  return items.filter((item) => allowed(item.url) && (item.title + " " + item.url).toLowerCase().includes(term));
}

export async function resolveSource(app: App, actor: Actor, projectId: string, url: string) {
  const project = await findProject(app.db, actor, projectId);
  if (!await canWriteProject(app.db, actor, project.id)) throw fail("ACTION_NOT_ALLOWED");
  if (!sourceUrl.safeParse(url).success) throw invalid("url", "INVALID_FORMAT");
  const github = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/);
  if (github) {
    const gh = await githubFor(app, project.id, github[1]);
    const number = Number(github[2]);
    if (number > 2147483647) throw invalid("url", "INVALID_FORMAT");
    const issue = await gh.client.getIssue(gh.installation, gh.repo, number).catch(() => { throw fail("ISSUE_LOOKUP_FAILED"); });
    if (!issue || issue.number !== number) throw fail("RESOURCE_NOT_FOUND");
    return {
      source: { url: url.toLowerCase(), title: issue.title.slice(0, 500) },
      async send(note: string, minutes?: number) {
        if (minutes) throw invalid("entry", "NOT_ALLOWED");
        return gh.client.comment(gh.installation, gh.repo, number, note);
      },
    };
  }
  const { jira, allowed } = await jiraFor(app, actor, project);
  if (!allowed(url)) throw fail("ACTION_NOT_ALLOWED");
  const source = await jira.get(url).catch((error) => { throw jiraFailure(error); });
  if (source.url !== url) throw fail("RESOURCE_NOT_FOUND");
  return { source, send: (note: string, minutes?: number, date?: string) => jira.post(url, note, minutes, date) };
}

export const postInput = z.strictObject({ expectedVersion: z.number().int().min(1), url: sourceUrl, entry: z.uuid(), confirmation: z.string().min(1).max(150).optional() });
type Post = z.infer<typeof postInput> & { taskId: string };

export async function postEntry(app: App, actor: Actor, input: Post, requestId: string) {
  const { taskId, expectedVersion, url, entry, confirmation } = input;
  const task = await getTask(app, actor, taskId);
  if (task.version !== expectedVersion) throw fail("VERSION_CONFLICT");
  const event = task.work.events.find((e) => e.id === entry);
  if (!event || (event.action.kind !== "solution" && event.action.kind !== "log") ||
      !task.work.sources.some((s) => s.url === url)) throw fail("RESOURCE_NOT_FOUND");
  const minutes = event.action.kind === "log" ? event.action.minutes : undefined;
  if (minutes && url.startsWith("https://github.com/")) throw invalid("entry", "NOT_ALLOWED");
  // 작업 로그는 보내는 사람의 공수로 쌓인다. 다른 사람의 기록을 내 이름으로 남기지 않는다.
  if (minutes && !actor.isServiceAccount && event.authorId !== actor.userPublicId) throw fail("ACTION_NOT_ALLOWED");
  const { source, send } = await resolveSource(app, actor, task.projectId, url);
  const preview = { taskId, expectedVersion, entry, source, note: event.action.note, minutes };
  const now = app.now().getTime();
  const signature = (expires: number) => expires + "." + keyedHash(app.env.AUTH_SECRET, "task-post",
    JSON.stringify([actor.token?.publicId, actor.userPublicId, preview, expires]));
  if (!confirmation) return { untrustedContent: { untrusted: true, preview }, confirmation: signature(now + 300_000) };
  const expires = Number(confirmation.split(".")[0]);
  if (!Number.isSafeInteger(expires) || expires <= now || signature(expires) !== confirmation) throw fail("PREVIEW_STALE");
  const reserved = await updateTask(app, actor, taskId, { expectedVersion, work: { kind: "sending", url, entry } }, requestId);
  const label = `[task-post] ${requestId}`;
  let remoteId: string | void;
  try {
    remoteId = await send(preview.note, minutes, event.createdAt);
  } catch (error) {
    logError(label + " 전송 실패", error);
    if (error instanceof ApiError && error.code !== "INTERNAL_ERROR") {
      // 보내기 전에 걸러진 요청이다. 예약을 풀고 그 사유를 그대로 돌려준다.
      await release(error);
      throw error;
    }
    if (rejected(error)) {
      // 원본 서비스가 요청을 받지 않았다(4xx). 등록되지 않은 것이 확실하므로 예약을 풀어 다시 보낼 수 있게 한다.
      await release(error);
      throw jiraFailure(error);
    }
    // 시간 초과, 연결 끊김, 5xx는 등록됐는지 알 수 없다. 예약을 유지해 재시도로 인한 중복을 막는다.
    throw fail("POST_UNCONFIRMED");
  }
  if (!remoteId || !/^\d+$/.test(remoteId)) {
    // 응답은 성공인데 ID를 읽지 못했다. 등록됐을 수 있으므로 예약을 유지한다.
    logError(label + " 등록 ID 없음", Error("원본 서비스가 등록 ID를 주지 않았습니다."));
    throw fail("POST_UNCONFIRMED");
  }
  try {
    const updated = await updateTask(app, actor, taskId, { expectedVersion: reserved.version,
      work: { kind: "posted", url, entry, remoteId } }, requestId);
    return { remoteId, version: updated.version };
  } catch (error) {
    // 외부에는 등록됐고 기록만 실패했다(동시 수정 등). 받은 ID를 돌려줘 reconcile_task_post에 그대로 넣을 수 있게 한다.
    logError(label + " 등록 뒤 기록 실패 remoteId=" + remoteId, error);
    return { remoteId, recorded: false, next: "reconcile_task_post" };
  }

  async function release(cause: unknown) {
    await updateTask(app, actor, taskId, { expectedVersion: reserved.version, work: { kind: "not_sent", url, entry } }, requestId)
      .catch((error: unknown) => logError(label + " 예약 해제 실패", error instanceof Error ? error : cause));
  }
}

/** 원본 서비스가 요청을 거절해 아무것도 등록되지 않은 것이 확실한 실패인지. 408·429는 처리 여부를 알 수 없다고 본다. */
function rejected(error: unknown) {
  const status = error instanceof JiraError || error instanceof GitHubError ? error.status : undefined;
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}
