import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { JIRA_IMPORT_MAX, JIRA_STATUS_FILTERS, type JiraImportResult, type JiraIssuePage, type JiraIssueView, type JiraStatusFilter } from "@/lib/jira-import";
import type { JiraIssue } from "../../../packages/cli/src/shared/jira";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { projects, tasks, taskSources } from "../db/schema";
import { ApiError, fail, invalid, logError } from "../http/errors";
import { canWriteProject } from "./development";
import { createTask, findProject, findTask, getTask, updateTask } from "./projects";
import { jiraFailure, usersOfJira } from "./jira-accounts";
import { importedDescription } from "./task-issues";
import { jiraFor } from "./task-sources";

/** Jira 이슈를 골라 프로젝트 작업으로 만든다(API 명세 27장, 코드·상태 정의서 23장). */
const issueKey = /^[A-Z][A-Z0-9_]*-[1-9]\d{0,9}$/;
export const importInput = z.strictObject({ keys: z.array(z.string().regex(issueKey)).min(1).max(JIRA_IMPORT_MAX) });
// 상태 분류는 번호로 묻는다. 이름은 Jira 사이트의 언어에 따라 다를 수 있다(2 할 일, 4 진행 중, 3 완료).
const STATUS_JQL: Record<JiraStatusFilter, string | null> = {
  open: "statusCategory != 3", todo: "statusCategory = 2", in_progress: "statusCategory = 4", done: "statusCategory = 3", all: null,
};
const TASK_STATUS = { new: "todo", indeterminate: "in_progress", done: "done" } as const;

async function writable(app: App, actor: Actor, projectId: string) {
  const project = await findProject(app.db, actor, projectId);
  // 연결한 Jira 계정이 보는 이슈가 그대로 보인다. 구성원에게만 연다.
  if (!(await canWriteProject(app.db, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
  return { project, ...(await jiraFor(app, actor, project)) };
}
async function lookup<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (error) {
    logError("[jira] 이슈 조회 실패", error);
    throw jiraFailure(error);
  }
}
async function withTasks<T extends JiraIssue>(app: App, projectId: number, items: T[]): Promise<(T & { taskId: string | null })[]> {
  const rows = items.length
    ? await app.db.select({ url: taskSources.url, taskId: tasks.publicId }).from(taskSources).innerJoin(tasks, eq(tasks.id, taskSources.taskId))
        .where(and(eq(taskSources.projectId, projectId), inArray(taskSources.url, items.map((item) => item.url))))
    : [];
  return items.map((item) => ({ ...item, taskId: rows.find((row) => row.url === item.url)?.taskId ?? null }));
}

export async function listJiraIssues(app: App, actor: Actor, projectId: string, query: URLSearchParams): Promise<JiraIssuePage> {
  const { project, jira, keys, allowed } = await writable(app, actor, projectId);
  const q = (query.get("q") ?? "").trim();
  const status = query.get("status") ?? "open";
  const assignee = query.get("assignee");
  if (q.length > 200) throw invalid("q", "TOO_LONG");
  if (!Object.hasOwn(JIRA_STATUS_FILTERS, status)) throw invalid("status", "NOT_ALLOWED");
  if (assignee && !/^[\w:-]{1,128}$/.test(assignee)) throw invalid("assignee", "INVALID_FORMAT");
  const visible = async (items: JiraIssue[]) => withTasks(app, project.id, items.filter((item) => allowed(item.url)));
  if (issueKey.test(q.toUpperCase())) {
    const key = q.toUpperCase();
    return { items: keys.includes(key.split("-")[0]) ? await visible(await lookup(jira.many([key]))) : [], nextCursor: null };
  }
  // 글자와 숫자만 남긴다. 따옴표나 JQL 연산자가 질의에 들어가지 않는다.
  const words = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (q && !words.length) return { items: [], nextCursor: null };
  const jql = [
    `project in (${keys.map((key) => `"${key}"`).join(",")})`,
    STATUS_JQL[status as JiraStatusFilter],
    assignee === "none" ? "assignee is EMPTY" : assignee ? `assignee = "${assignee}"` : null,
    words.length ? `summary ~ "${words.map((word) => word + "*").join(" ")}"` : null,
  ].filter(Boolean).join(" AND ") + " ORDER BY updated DESC";
  const page = await lookup(jira.page(jql, query.get("cursor") || undefined));
  return { items: await visible(page.items), nextCursor: page.nextCursor };
}

export async function listJiraAssignees(app: App, actor: Actor, projectId: string) {
  const { jira, keys } = await writable(app, actor, projectId);
  // 사용자 조회 권한이 없는 계정일 수 있다. 거르기만 못 하고 가져오기는 된다.
  const items = await jira.assignees(keys).catch((error) => {
    logError("[jira] 담당자 조회 실패", error);
    return [];
  });
  return { items: items.sort((a, b) => a.name.localeCompare(b.name, "ko")) };
}

/** onlyAssignee 를 주면 그 Jira 계정에 배정된, 끝나지 않은 이슈만 만든다(내 업무). */
export async function importJiraIssues(app: App, actor: Actor, projectId: string, input: z.infer<typeof importInput>, requestId: string, onlyAssignee?: string): Promise<JiraImportResult> {
  const { project, jira, keys: projectKeys } = await writable(app, actor, projectId);
  if (!project.isActive) throw fail("ACTION_NOT_ALLOWED");
  const wanted = [...new Set(input.keys)];
  const allowedKeys = wanted.filter((key) => projectKeys.includes(key.split("-")[0]));
  const found = await withTasks(app, project.id, await lookup(jira.describe(allowedKeys)));
  const people = await usersOfJira(app.db, project.id, found.flatMap((item) => item.assigneeId ?? []));
  const result: JiraImportResult = { created: [], skipped: [], failed: [] };
  for (const key of wanted) {
    // 다른 프로젝트로 옮긴 이슈는 새 번호로 온다. 고른 번호와 다르면 만들지 않는다.
    const issue = found.find((item) => item.key === key);
    if (!issue) result.failed.push(key);
    else if (issue.taskId) result.skipped.push(key);
    else if (onlyAssignee && (issue.assigneeId !== onlyAssignee || issue.category === "done")) result.failed.push(key);
    else {
      try {
        const { task } = await createTask(app, actor, projectId, {
          title: issue.title.trim().slice(0, 200) || key, status: TASK_STATUS[issue.category], sources: [{ url: issue.url, title: issue.title.trim() || key }],
          description: importedDescription(issue.description),
          assigneeId: issue.assigneeId ? people.get(issue.assigneeId) : undefined,
        }, null, requestId);
        result.created.push({ key, taskId: task.id });
      } catch (error) {
        // 동시에 다른 사람이 같은 이슈를 가져왔다.
        if (error instanceof ApiError && error.extra.fields?.some((field) => field.field === "url" && field.code === "DUPLICATE")) result.skipped.push(key);
        else {
          logError(`[jira] ${key} 가져오기 실패`, error);
          result.failed.push(key);
        }
      }
    }
  }
  return result;
}

export const descriptionInput = z.strictObject({ expectedVersion: z.number().int().positive() });
/** 설명 없이 가져온 작업의 빈 설명을 Jira 설명으로 채운다. 사람이 쓴 설명은 덮지 않는다. */
export async function fillJiraDescription(app: App, actor: Actor, taskId: string, { expectedVersion }: z.infer<typeof descriptionInput>, requestId: string) {
  const { task, project } = await findTask(app.db, actor, taskId);
  const { jira, allowed } = await writable(app, actor, project.publicId);
  if (task.version !== expectedVersion) throw fail("VERSION_CONFLICT");
  if (task.description?.trim()) throw fail("INVALID_TRANSITION");
  const sources = await app.db.select({ url: taskSources.url }).from(taskSources).where(eq(taskSources.taskId, task.id));
  const keys = sources.filter(({ url }) => allowed(url)).map(({ url }) => jira.keyOf(url)).slice(0, 100);
  const found = (await lookup(jira.describe(keys))).filter((issue) => keys.includes(issue.key) && issue.description);
  const description = importedDescription(found.map((issue) => (found.length > 1 ? issue.key + "\n" : "") + issue.description).join("\n\n"));
  return description ? updateTask(app, actor, taskId, { expectedVersion, description }, requestId) : getTask(app, actor, taskId);
}

/** 작업에 연결된 Jira 원본의 지금 상태. 저장하지 않는다. */
export async function taskJiraStatus(app: App, actor: Actor, taskId: string): Promise<{ items: JiraIssueView[] }> {
  const { task } = await findTask(app.db, actor, taskId);
  const sources = await app.db.select({ url: taskSources.url }).from(taskSources).where(eq(taskSources.taskId, task.id));
  if (!sources.some(({ url }) => url.includes("/browse/"))) return { items: [] };
  const [project] = await app.db.select().from(projects).where(eq(projects.id, task.projectId));
  const { jira, allowed } = await jiraFor(app, actor, project);
  const wanted = sources.filter(({ url }) => allowed(url)).map(({ url }) => jira.keyOf(url));
  const items = await lookup(jira.many(wanted.slice(0, 100)));
  return { items: items.filter((item) => wanted.includes(item.key)).map((item) => ({ ...item, taskId: task.publicId })) };
}
