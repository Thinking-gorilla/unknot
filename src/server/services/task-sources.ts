import { z } from "zod";
import { jiraClient } from "../../../packages/cli/src/jira";
import { sourceUrl } from "@/lib/task-work";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { fail, invalid } from "../http/errors";
import { keyedHash } from "../security/keys";
import { activeLinks, canWriteProject, usableRepo } from "./development";
import { findProject, getTask, updateTask } from "./projects";

const projectKeys = z.record(z.uuid(), z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).min(1));

function jiraFor(app: App, projectId: string) {
  try {
    const keys = projectKeys.parse(JSON.parse(app.env.MCP_JIRA_PROJECTS ?? "{}"))[projectId];
    if (!keys) throw fail("JIRA_NOT_CONFIGURED");
    const jira = jiraClient(app.env);
    function allowed(url: string) {
      try { return keys.includes(jira.keyOf(url).split("-")[0]); }
      catch { return false; }
    }
    return { jira, keys, allowed };
  } catch {
    throw fail("JIRA_NOT_CONFIGURED");
  }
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
  const { keys, jira, allowed } = jiraFor(app, project.publicId);
  const items = await jira.search("project in (" + keys.join(",") + ") AND resolution = Unresolved ORDER BY updated DESC", 100)
    .catch(() => { throw fail("ISSUE_LOOKUP_FAILED"); });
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
  const { jira, allowed } = jiraFor(app, project.publicId);
  if (!allowed(url)) throw fail("ACTION_NOT_ALLOWED");
  const source = await jira.get(url).catch(() => { throw fail("ISSUE_LOOKUP_FAILED"); });
  if (source.url !== url) throw fail("RESOURCE_NOT_FOUND");
  return { source, send: (note: string, minutes?: number, date?: string) => jira.post(url, note, minutes, date) };
}

type Post = { taskId: string; expectedVersion: number; url: string; entry: string; confirmation?: string };

export async function postEntry(app: App, actor: Actor, input: Post, requestId: string) {
  const { taskId, expectedVersion, url, entry, confirmation } = input;
  const task = await getTask(app, actor, taskId);
  if (task.version !== expectedVersion) throw fail("VERSION_CONFLICT");
  const event = task.work.events.find((e) => e.id === entry);
  if (!event || (event.action.kind !== "solution" && event.action.kind !== "log") ||
      !task.work.sources.some((s) => s.url === url)) throw fail("RESOURCE_NOT_FOUND");
  const minutes = event.action.kind === "log" ? event.action.minutes : undefined;
  if (minutes && url.startsWith("https://github.com/")) throw invalid("entry", "NOT_ALLOWED");
  const { source, send } = await resolveSource(app, actor, task.projectId, url);
  const preview = { taskId, expectedVersion, entry, source, note: event.action.note, minutes };
  const now = app.now().getTime();
  const signature = (expires: number) => expires + "." + keyedHash(app.env.AUTH_SECRET, "task-post",
    JSON.stringify([actor.token?.publicId, actor.userPublicId, preview, expires]));
  if (!confirmation) return { untrustedContent: { untrusted: true, preview }, confirmation: signature(now + 300_000) };
  const expires = Number(confirmation.split(".")[0]);
  if (!Number.isSafeInteger(expires) || expires <= now || signature(expires) !== confirmation) throw fail("PREVIEW_STALE");
  const reserved = await updateTask(app, actor, taskId, { expectedVersion, work: { kind: "sending", url, entry } }, requestId);
  try {
    const remoteId = await send(preview.note, minutes, event.createdAt);
    if (!remoteId || !/^\d+$/.test(remoteId)) throw fail("POST_UNCONFIRMED");
    const updated = await updateTask(app, actor, taskId, { expectedVersion: reserved.version,
      work: { kind: "posted", url, entry, remoteId } }, requestId);
    return { remoteId, version: updated.version };
  } catch {
    // 등록 결과가 불명확하면 전송 예약을 유지해 재시도로 인한 중복을 막는다.
    throw fail("POST_UNCONFIRMED");
  }
}
