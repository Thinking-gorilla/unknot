import { and, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { MY_IMPORT_MAX, type MyImportResult, type MyIssue, type MyIssues, type SourceState } from "@/lib/my-work";
import { sourceUrl } from "@/lib/task-work";
import type { JiraIssue } from "../../../packages/cli/src/shared/jira";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { githubAccounts, githubInstallations, githubRepositories, projectMembers, projectRepositories, projects, taskIssueLinks, tasks, taskSources, tickets, users } from "../db/schema";
import { ApiError, logError } from "../http/errors";
import { GitHubError, type GitHubIssue } from "../integrations/github";
import { jiraAccountOf, jiraFailure, jiraOfActor, jiraSite } from "./jira-accounts";
import { importJiraIssues } from "./jira-import";
import { taskViews } from "./projects";
import { projectScope, ticketScope } from "./scope";
import { jiraKeysOf } from "./service-connections";
import { madeByUnknot, taskFromIssue } from "./task-issues";

/** 내 업무(API 명세 28장, 코드·상태 정의서 24.2). 프로젝트를 넘나들며 나에게 배정된 일을 모은다. */
export const myImportInput = z.strictObject({ items: z.array(z.strictObject({ url: sourceUrl, projectId: z.uuid() })).min(1).max(MY_IMPORT_MAX) });
const TASK_MAX = 500;
const JIRA_PAGES = 4;

const myProjects = async (app: App, actor: Actor) =>
  (await app.db.select({ project: projects }).from(projects)
    .innerJoin(projectMembers, and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, actor.userId)))
    .where(and(eq(projects.organizationId, actor.organizationId), eq(projects.isActive, true))).orderBy(projects.name)).map((row) => row.project);
type Project = Awaited<ReturnType<typeof myProjects>>[number];
const ref = (project: Project) => ({ id: project.publicId, name: project.name });

export async function myTasks(app: App, actor: Actor) {
  const rows = await app.db.select({ task: tasks, project: projects }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.assigneeUserId, actor.userId), ne(tasks.status, "done"), eq(projects.isActive, true), projectScope(actor)))
    .orderBy(sql`(${tasks.status} = 'in_progress') desc`, sql`${tasks.dueDate} nulls last`, tasks.id).limit(TASK_MAX + 1);
  const views = await taskViews(app.db, actor, rows.slice(0, TASK_MAX).map((row) => row.task));
  const [{ openTickets }] = await app.db.select({ openTickets: sql<number>`count(*)::int` }).from(tickets)
    .where(and(await ticketScope(app.db, actor), eq(tickets.assigneeUserId, actor.userId), notInArray(tickets.status, ["resolved", "closed"])));
  return { items: views.map((view, i) => ({ ...view, project: ref(rows[i].project) })), truncated: rows.length > TASK_MAX, openTickets };
}

async function assignedInJira(app: App, actor: Actor, list: Project[]): Promise<{ state: SourceState; issues: (JiraIssue & { projects: Project[] })[]; truncated: boolean }> {
  const keyed = list.map((project) => ({ project, keys: jiraKeysOf(app, project).keys })).filter(({ keys }) => keys.length);
  if (!keyed.length || !jiraSite(app)) return { state: "unset", issues: [], truncated: false };
  try {
    const jira = await jiraOfActor(app, actor);
    const keys = [...new Set(keyed.flatMap((item) => item.keys))];
    const jql = `project in (${keys.map((key) => `"${key}"`).join(",")}) AND assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC`;
    const found = new Map<string, JiraIssue>();
    let cursor: string | null = null;
    for (let page = 0; page < JIRA_PAGES; page++) {
      const next: { items: JiraIssue[]; nextCursor: string | null } = await jira.page(jql, cursor ?? undefined).catch((error) => {
        logError("[my-work] Jira 조회 실패", error);
        throw jiraFailure(error);
      });
      for (const issue of next.items) found.set(issue.key, issue);
      cursor = next.nextCursor;
      if (!cursor) break;
    }
    const issues = [...found.values()].map((issue) => ({ ...issue, projects: keyed.filter((item) => item.keys.includes(issue.key.split("-")[0])).map((item) => item.project) }))
      .filter((issue) => issue.projects.length);
    return { state: "ok", issues, truncated: !!cursor };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const state = error.code === "JIRA_ACCOUNT_REQUIRED" ? "required" : error.code === "JIRA_ACCOUNT_REJECTED" ? "rejected" : "failed";
    return { state, issues: [], truncated: false };
  }
}

/** 내 프로젝트들이 연결한, 지금 쓸 수 있는 저장소. */
async function myRepositories(app: App, list: Project[]) {
  if (!list.length) return [];
  const rows = await app.db.select({ projectId: projectRepositories.projectId, repo: githubRepositories, installationId: githubInstallations.installationId }).from(projectRepositories)
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(and(inArray(projectRepositories.projectId, list.map((project) => project.id)), isNull(projectRepositories.removedAt),
      eq(githubRepositories.accessible, true), eq(githubRepositories.allowed, true), eq(githubInstallations.status, "active")));
  return [...new Map(rows.map((row) => [row.repo.id, row])).values()].map((row) => ({
    repo: row.repo, installationId: row.installationId,
    projects: list.filter((project) => rows.some((other) => other.repo.id === row.repo.id && other.projectId === project.id)),
  }));
}
type Repository = Awaited<ReturnType<typeof myRepositories>>[number];
const loginOf = async (app: App, actor: Actor) =>
  (await app.db.select({ login: githubAccounts.login }).from(githubAccounts).where(eq(githubAccounts.userId, actor.userId)))[0]?.login ?? null;

async function assignedInGithub(app: App, actor: Actor, list: Project[]) {
  const issues: { issue: GitHubIssue; at: Repository }[] = [];
  const failed: string[] = [];
  const result = (state: SourceState) => ({ state, issues, failed });
  const repositories = await myRepositories(app, list);
  const github = app.github;
  if (!repositories.length || !github) return result("unset");
  const login = await loginOf(app, actor);
  if (!login) return result("required");
  for (let i = 0; i < repositories.length; i += 5) {
    await Promise.all(repositories.slice(i, i + 5).map(async (at) => {
      try {
        for (const issue of await github.listIssues(at.installationId, at.repo.fullName, { assignee: login })) if (!madeByUnknot(issue)) issues.push({ issue, at });
      } catch (error) {
        // 이 저장소의 담당자가 될 수 없는 계정이면 GitHub가 422로 답한다. 배정된 이슈가 없는 것이다.
        if (error instanceof GitHubError && error.status === 422) return;
        logError("[my-work] GitHub 조회 실패 " + at.repo.fullName, error);
        failed.push(at.repo.fullName);
      }
    }));
  }
  return result(failed.length === repositories.length ? "failed" : "ok");
}

export async function myIssues(app: App, actor: Actor): Promise<MyIssues> {
  const list = await myProjects(app, actor);
  const [jira, github] = await Promise.all([assignedInJira(app, actor, list), assignedInGithub(app, actor, list)]);
  const all: (MyIssue & { repositoryId?: number; number?: number })[] = [
    ...jira.issues.map((issue) => ({ source: "jira" as const, url: issue.url, key: issue.key, title: issue.title, status: issue.status, category: issue.category, projects: issue.projects.map(ref), task: null })),
    ...github.issues.map(({ issue, at }) => ({ source: "github" as const, url: issue.url.toLowerCase(), key: `${at.repo.fullName}#${issue.number}`, title: issue.title || `#${issue.number}`,
      status: "열림", category: "new" as const, projects: at.projects.map(ref), task: null, repositoryId: at.repo.id, number: issue.number })),
  ];
  // 이미 작업에 연결된 이슈: 원본 주소(내 프로젝트 안)와 GitHub 이슈 연결(저장소 전체)을 함께 본다.
  const columns = { id: tasks.publicId, title: tasks.title, assigneeId: tasks.assigneeUserId, assignee: users.name, projectId: tasks.projectId };
  const urls = all.map((item) => item.url);
  const sources = urls.length
    ? await app.db.select({ ...columns, url: taskSources.url }).from(taskSources).innerJoin(tasks, eq(tasks.id, taskSources.taskId)).leftJoin(users, eq(users.id, tasks.assigneeUserId))
        .where(and(inArray(taskSources.projectId, list.map((project) => project.id)), inArray(taskSources.url, urls)))
    : [];
  const numbers = all.flatMap((item) => item.number ?? []);
  const links = numbers.length
    ? await app.db.select({ ...columns, repositoryId: taskIssueLinks.repositoryId, number: taskIssueLinks.issueNumber }).from(taskIssueLinks).innerJoin(tasks, eq(tasks.id, taskIssueLinks.taskId))
        .leftJoin(users, eq(users.id, tasks.assigneeUserId))
        .where(and(inArray(taskIssueLinks.repositoryId, all.flatMap((item) => item.repositoryId ?? [])), inArray(taskIssueLinks.issueNumber, numbers), ne(taskIssueLinks.status, "not_created")))
    : [];
  const items = all.flatMap(({ repositoryId, number, ...item }): MyIssue[] => {
    const linked = [...sources.filter((row) => row.url === item.url), ...links.filter((row) => number !== undefined && row.repositoryId === repositoryId && row.number === number)];
    if (linked.some((row) => row.assigneeId === actor.userId)) return [];
    if (!linked.length) return [item];
    const row = linked.find((one) => list.some((project) => project.id === one.projectId));
    // 볼 수 없는 프로젝트의 작업이면 제목을 알리지 않는다.
    if (!row) return [];
    return [{ ...item, task: { id: row.id, projectId: list.find((project) => project.id === row.projectId)!.publicId, title: row.title, assignee: row.assignee } }];
  });
  return { items, truncated: jira.truncated, jira: jira.state, github: github.state, failedRepositories: github.failed };
}

export async function importMyIssues(app: App, actor: Actor, input: z.infer<typeof myImportInput>, requestId: string): Promise<MyImportResult> {
  const list = await myProjects(app, actor);
  const result: MyImportResult = { created: [], skipped: [], failed: [] };
  const wanted = [...new Map(input.items.map((item) => [item.url, item])).values()];
  const site = jiraSite(app);
  const account = await jiraAccountOf(app.db, actor.userId);
  const byProject = new Map<string, Map<string, string>>();
  const github: { url: string; project: Project }[] = [];
  for (const { url, projectId } of wanted) {
    const project = list.find((item) => item.publicId === projectId);
    const key = url.split("/browse/")[1];
    if (!project) result.failed.push(url);
    else if (url.startsWith("https://github.com/")) github.push({ url, project });
    else if (!account || url !== `${site}/browse/${key}`) result.failed.push(url);
    else byProject.set(projectId, (byProject.get(projectId) ?? new Map()).set(key, url));
  }
  for (const [projectId, keys] of byProject) {
    try {
      const done = await importJiraIssues(app, actor, projectId, { keys: [...keys.keys()] }, requestId, account!.accountId);
      result.created.push(...done.created.map(({ key, taskId }) => ({ url: keys.get(key)!, taskId })));
      result.skipped.push(...done.skipped.map((key) => keys.get(key)!));
      result.failed.push(...done.failed.map((key) => keys.get(key)!));
    } catch (error) {
      // 앞에서 만든 작업은 이미 저장됐다. 남은 것만 실패로 알린다.
      logError("[my-work] Jira 가져오기 실패", error);
      result.failed.push(...keys.values());
    }
  }
  const login = github.length ? await loginOf(app, actor) : null;
  const repositories = github.length ? await myRepositories(app, list) : [];
  for (const { url, project } of github) {
    const [, owner, name, , number] = new URL(url).pathname.split("/");
    const at = repositories.find((item) => item.repo.fullName.toLowerCase() === `${owner}/${name}`.toLowerCase() && item.projects.some((one) => one.id === project.id));
    try {
      const issue = at && login && app.github ? await app.github.getIssue(at.installationId, at.repo.fullName, Number(number)) : null;
      if (!at || !login || !issue || issue.number !== Number(number) || issue.state !== "open" || !issue.assignees.includes(login) || madeByUnknot(issue)) {
        result.failed.push(url);
        continue;
      }
      const taskId = await taskFromIssue(app, project, at.repo.id, issue, actor.userId, { actor, requestId, login });
      if (taskId) result.created.push({ url, taskId });
      else result.skipped.push(url);
    } catch (error) {
      logError("[my-work] GitHub 가져오기 실패 " + url, error);
      result.failed.push(url);
    }
  }
  return result;
}
