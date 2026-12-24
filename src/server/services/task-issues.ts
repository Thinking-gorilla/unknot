import { randomUUID } from "node:crypto";
import { completionGaps } from "@/lib/task-work";
import { workHistory } from "./task-work";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import {
  githubAccounts,
  githubInstallations,
  githubRepositories,
  projectMembers,
  projectRepositories,
  projects,
  taskIssueLinks,
  taskSources,
  tasks,
  users,
  type TaskIssueStatus,
  type TransferError,
} from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { type GitHubIssue } from "../integrations/github";
import { GITHUB_TASK_ISSUE_QUEUE } from "../integrations/queue";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { canWriteProject, targetLink, usableRepo } from "./development";
import { createIssueOnce, duplicateMarkerMessage, markedIssues, moveStale, repoContext, STALE_MESSAGE, staleCondition } from "./issue-creation";
import { iso } from "./paging";
import { projectScope } from "./scope";

/** 작업과 GitHub 이슈(F-23, 코드·상태 정의서 15.6). 이관과 같은 상태·복구를 쓴다. */

type Link = typeof taskIssueLinks.$inferSelect;
type Task = typeof tasks.$inferSelect;
type Project = typeof projects.$inferSelect;
const ACTIVE: TaskIssueStatus[] = ["queued", "in_progress", "linked", "needs_review"];
const NO_ID = "00000000-0000-0000-0000-000000000000";
const PAUSED = "저장소를 쓸 수 없어 동기화를 멈췄습니다(설치·허용·접근 확인).";
const markerLine = (marker: string) => `<!-- unknot:task:${marker} -->`;
/** unknot 이 만든 이슈(이관·작업 식별표). 가져오기에서 뺀다. */
export const madeByUnknot = (issue: GitHubIssue) => issue.byApp || /<!-- unknot:(transfer|task):/.test(issue.body ?? "");

export const issueInput = z.strictObject({ title: text(256), body: z.string().max(19_000).default(""), repositoryId: uuid.optional() });
export const manualLinkInput = z.strictObject({ issueNumber: z.number().int().min(1), reason: text(500) });
export const accountsInput = z.strictObject({
  items: z.array(z.strictObject({ login: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/), userId: uuid })).max(500),
});

async function findTask(db: Db, actor: Actor, publicId: string, lock = false) {
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
  const q = db
    .select({ task: tasks, project: projects })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.publicId, uuid.safeParse(publicId).data ?? NO_ID), projectScope(actor)));
  const [row] = lock ? await q.for("update", { of: tasks }) : await q;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

async function assertWriter(db: Db, actor: Actor, projectId: number) {
  if (!(await canWriteProject(db, actor, projectId))) throw fail("ACTION_NOT_ALLOWED");
}

async function activeLink(db: Db, taskId: number) {
  const [row] = await db.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.taskId, taskId), inArray(taskIssueLinks.status, ACTIVE)));
  return row ?? null;
}

async function latestLink(db: Db, taskId: number) {
  const [row] = await db.select().from(taskIssueLinks).where(eq(taskIssueLinks.taskId, taskId)).orderBy(sql`${taskIssueLinks.id} desc`).limit(1);
  return row ?? null;
}

async function pausedReason(db: Db, link: Link) {
  if (link.status !== "linked") return null;
  return (await usableRepo(db, link.repositoryId)) ? link.syncPausedReason : (link.syncPausedReason ?? PAUSED);
}

export async function linkView(db: Db, link: Link) {
  const [repo] = await db.select().from(githubRepositories).where(eq(githubRepositories.id, link.repositoryId));
  const [account] = link.assigneeLogin
    ? await db
        .select({ id: users.publicId, name: users.name })
        .from(githubAccounts)
        .innerJoin(users, eq(users.id, githubAccounts.userId))
        .where(and(eq(githubAccounts.organizationId, link.organizationId), eq(githubAccounts.login, link.assigneeLogin)))
    : [];
  return {
    id: link.publicId,
    status: link.status,
    origin: link.origin,
    repository: { fullName: repo.fullName },
    issueNumber: link.issueNumber,
    url: link.issueUrl,
    issueState: link.issueState,
    assignee: link.assigneeLogin ? { login: link.assigneeLogin, user: account ?? null } : null,
    syncPausedReason: await pausedReason(db, link),
    error: link.errorKind ? { kind: link.errorKind, message: link.errorMessage } : null,
    attempts: link.attempts,
    createdAt: iso(link.createdAt),
    updatedAt: iso(link.updatedAt),
  };
}

/** 작업 응답에 붙이는 요약(API 명세 19.5). 여러 작업을 한꺼번에 읽는다: 활성 연결, 없으면 가장 최근 연결. */
export async function taskIssueSummaries(db: Db, taskIds: number[]) {
  const out = new Map<number, { status: Link["status"]; origin: Link["origin"]; issueNumber: number | null; url: string | null; issueState: Link["issueState"]; syncPausedReason: string | null }>();
  if (!taskIds.length) return out;
  const rows = await db.select().from(taskIssueLinks).where(inArray(taskIssueLinks.taskId, taskIds)).orderBy(sql`${taskIssueLinks.id} desc`);
  const chosen = taskIds.flatMap((taskId) => {
    const own = rows.filter((row) => row.taskId === taskId);
    const link = own.find((row) => ACTIVE.includes(row.status)) ?? own[0];
    return link ? [link] : [];
  });
  // 동기화가 멈췄는지는 연결된 이슈의 저장소가 쓸 수 있는 상태인지로 본다(pausedReason 과 같은 규칙).
  const repositoryIds = [...new Set(chosen.filter((link) => link.status === "linked").map((link) => link.repositoryId))];
  const usable = repositoryIds.length
    ? await db
        .select({ id: githubRepositories.id })
        .from(githubRepositories)
        .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
        .where(and(inArray(githubRepositories.id, repositoryIds), eq(githubRepositories.accessible, true), eq(githubRepositories.allowed, true), eq(githubInstallations.status, "active")))
    : [];
  for (const link of chosen) {
    const paused = link.status !== "linked" ? null : usable.some((repo) => repo.id === link.repositoryId) ? link.syncPausedReason : (link.syncPausedReason ?? PAUSED);
    out.set(link.taskId, { status: link.status, origin: link.origin, issueNumber: link.issueNumber, url: link.issueUrl, issueState: link.issueState, syncPausedReason: paused });
  }
  return out;
}

export async function taskIssueSummary(db: Db, taskId: number) {
  return (await taskIssueSummaries(db, [taskId])).get(taskId) ?? null;
}

/** 연결된 작업의 제목·완료 전환은 GitHub 기준이다(코드·상태 정의서 15.6). */
export async function assertTaskEditable(db: Db, task: Task, change: { title?: string; status?: string }) {
  const link = await activeLink(db, task.id);
  if (!link || link.status !== "linked") return;
  if (change.title !== undefined && change.title !== task.title) throw invalid("title", "NOT_ALLOWED");
  if (change.status === "done" && task.status !== "done" && link.issueState !== "closed") throw invalid("status", "NOT_ALLOWED");
}

// ── 만들기 ─────────────────────────────────────────────────────

/** 작업 이슈 대상 저장소(코드·상태 정의서 19.3). 비우면 기본 저장소. */
async function issueTarget(app: App, db: Db, projectId: number, repositoryPublicId?: string | null) {
  const target = await targetLink(db, projectId, repositoryPublicId ?? null);
  if (!app.github || !target) throw invalid(repositoryPublicId ? "repositoryId" : "repository", "NOT_ALLOWED");
  return target;
}

export async function previewTaskIssue(app: App, actor: Actor, taskPublicId: string, repositoryPublicId: string | null = null) {
  const { task, project } = await findTask(app.db, actor, taskPublicId);
  await assertWriter(app.db, actor, project.id);
  const usable = await issueTarget(app, app.db, project.id, repositoryPublicId);
  const body = [task.description ?? "", "", `unknot 작업: ${app.env.APP_URL}/ops/projects/${project.publicId}?task=${task.publicId}`].join("\n").trim();
  return { repository: { id: usable.repo.publicId, label: usable.link.label, fullName: usable.repo.fullName }, title: task.title, body };
}

export async function requestTaskIssue(app: App, actor: Actor, taskPublicId: string, input: z.infer<typeof issueInput>, requestId: string) {
  const result = await app.db.transaction(async (tx) => {
    const { task, project } = await findTask(tx, actor, taskPublicId, true);
    await assertWriter(tx, actor, project.id);
    const current = await activeLink(tx, task.id);
    if (current) return { link: current, created: false };
    const usable = await issueTarget(app, tx, project.id, input.repositoryId);
    const marker = randomUUID();
    const [link] = await tx
      .insert(taskIssueLinks)
      .values({
        organizationId: actor.organizationId,
        taskId: task.id,
        repositoryId: usable.repo.id,
        origin: "created",
        marker,
        title: input.title,
        body: `${input.body}\n\n${markerLine(marker)}`.trim(),
        createdBy: actor.userId,
      })
      .onConflictDoNothing()
      .returning();
    if (!link) return { link: (await activeLink(tx, task.id))!, created: false };
    await app.queue.send(tx, GITHUB_TASK_ISSUE_QUEUE, { linkId: link.publicId });
    await audit(tx, { actor, requestId }, { action: "task.issue_requested", targetType: "task", targetId: task.publicId, after: { repository: usable.repo.fullName, title: input.title } });
    return { link, created: true };
  });
  return { link: await linkView(app.db, result.link), created: result.created };
}

export async function getTaskIssue(app: App, actor: Actor, taskPublicId: string) {
  const { task } = await findTask(app.db, actor, taskPublicId);
  const link = (await activeLink(app.db, task.id)) ?? (await latestLink(app.db, task.id));
  if (!link) throw fail("RESOURCE_NOT_FOUND");
  return linkView(app.db, link);
}

// ── 동기화 ─────────────────────────────────────────────────────

/** 담당자가 여럿이면 이미 정한 계정(kept)을 유지한다. */
async function assigneeOf(db: Db, organizationId: number, issue: GitHubIssue, kept?: string | null) {
  const login = kept && issue.assignees.includes(kept) ? kept : (issue.assignees[0] ?? null);
  if (!login) return { login: null, userId: null };
  const [row] = await db.select({ userId: githubAccounts.userId }).from(githubAccounts).where(and(eq(githubAccounts.organizationId, organizationId), eq(githubAccounts.login, login)));
  return { login, userId: row?.userId ?? null };
}

/** GitHub 현재 값을 작업에 반영한다: 제목, 열림·닫힘, 담당자. */
async function applyIssue(app: App, tx: Db, link: Link, issue: GitHubIssue) {
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, link.taskId)).for("update");
  const who = await assigneeOf(tx, link.organizationId, issue, link.assigneeLogin);
  const events = await workHistory(tx, task.id);
  const set: Partial<Task> = { title: (issue.title || task.title).slice(0, 200) };
  const full = new Set(events.flatMap(({ id, action }) => action.kind === "handoff" && !action.repo ? [id] : []));
  const transferred = events.some(({ action }) => action.kind === "decision" && action.accepted && full.has(action.request));
  if (!transferred || who.login !== link.assigneeLogin) set.assigneeUserId = who.userId;
  if (issue.state === "closed" && !completionGaps(events).length) {
    Object.assign(set, { status: "done", progress: 100 });
  } else if (task.status === "done") Object.assign(set, { status: "in_progress", progress: Math.min(task.progress, 99) });
  const changed = (Object.keys(set) as (keyof Task)[]).some((k) => set[k] !== task[k]);
  if (changed) await tx.update(tasks).set({ ...set, version: task.version + 1, updatedAt: app.now() }).where(eq(tasks.id, task.id));
  await tx
    .update(taskIssueLinks)
    .set({ issueState: issue.state, issueUrl: issue.url, assigneeLogin: who.login, syncPausedReason: null, syncedAt: app.now(), updatedAt: app.now() })
    .where(eq(taskIssueLinks.id, link.id));
}

/** 연결 하나를 GitHub 현재 값으로 맞춘다. 이슈가 없어졌으면 연결 끊김. */
async function refreshLink(app: App, link: Link) {
  const context = await repoContext(app.db, link.repositoryId);
  if (!app.github || !(await usableRepo(app.db, link.repositoryId))) {
    await app.db.update(taskIssueLinks).set({ syncPausedReason: PAUSED, updatedAt: app.now() }).where(eq(taskIssueLinks.id, link.id));
    return "paused" as const;
  }
  const issue = await app.github.getIssue(context.installation.installationId, context.repo.fullName, link.issueNumber!);
  await app.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(taskIssueLinks).where(eq(taskIssueLinks.id, link.id)).for("update");
    if (locked.status !== "linked") return;
    if (!issue) {
      await tx.update(taskIssueLinks).set({ status: "disconnected", syncedAt: app.now(), updatedAt: app.now() }).where(eq(taskIssueLinks.id, link.id));
      return;
    }
    await applyIssue(app, tx, locked, issue);
  });
  return issue ? ("synced" as const) : ("disconnected" as const);
}

/** 가져오기를 만들 사람: 프로젝트 담당자, 없으면 관리자. */
async function importer(db: Db, project: Project) {
  const [owner] = await db.select({ id: projectMembers.userId }).from(projectMembers).where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.role, "owner"))).orderBy(asc(projectMembers.userId)).limit(1);
  if (owner) return owner.id;
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.organizationId, project.organizationId), eq(users.role, "admin"), eq(users.status, "active")))
    .orderBy(asc(users.id))
    .limit(1);
  return admin?.id ?? null;
}

type Scope = { mode: "off" | "label" | "milestone"; value: string | null };
const inScope = (scope: Scope, issue: GitHubIssue) =>
  issue.state === "open" && ((scope.mode === "label" && issue.labels.includes(scope.value!)) || (scope.mode === "milestone" && issue.milestone === scope.value));

/** 범위 안의 이슈 하나를 할 일 작업으로 가져온다. 이미 연결된 이슈·unknot 이 만든 이슈는 뺀다. 범위는 저장소 연결마다다(19.3). */
async function importIssue(app: App, project: Project, scope: Scope, repositoryId: number, issue: GitHubIssue) {
  if (madeByUnknot(issue) || !inScope(scope, issue)) return false;
  const creator = await importer(app.db, project);
  return !!creator && !!(await taskFromIssue(app, project, repositoryId, issue, creator));
}

/** 원본 이슈의 설명을 작업 설명으로 쓸 수 있게 다듬는다(5,000자까지). 비면 null. */
export function importedDescription(text: string | null | undefined) {
  const clean = (text ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/\r\n?/g, "\n").replaceAll("\0", "").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= 5000) return clean || null;
  const tail = "\n(원본이 길어 잘렸습니다)";
  return clean.slice(0, 5000 - tail.length).toWellFormed() + tail;
}

/** GitHub 이슈로 작업을 만들고 연결한다. 이미 다른 작업에 있으면 null. login 을 주면 그 계정을 담당자로 본다. */
export async function taskFromIssue(app: App, project: Project, repositoryId: number, issue: GitHubIssue, creator: number, by?: { actor: Actor; requestId: string; login: string }) {
  return app.db.transaction(async (tx) => {
    // 같은 이슈는 작업 하나에만(코드·상태 정의서 15.6). 저장소를 쓰는 다른 프로젝트가 먼저 가져왔으면 건너뛴다.
    await tx.execute(sql`select pg_advisory_xact_lock(${repositoryId}, ${issue.number})`);
    const [taken] = await tx
      .select({ id: taskIssueLinks.id })
      .from(taskIssueLinks)
      .where(and(eq(taskIssueLinks.repositoryId, repositoryId), eq(taskIssueLinks.issueNumber, issue.number), ne(taskIssueLinks.status, "not_created")));
    if (taken) return null;
    const [collected] = await tx.select().from(taskSources)
      .where(and(eq(taskSources.projectId, project.id), eq(taskSources.url, issue.url.toLowerCase())));
    if (collected) return null;
    const who = await assigneeOf(tx, project.organizationId, issue, by?.login);
    const [task] = await tx
      .insert(tasks)
      .values({ projectId: project.id, title: (issue.title || `#${issue.number}`).slice(0, 200), description: importedDescription(issue.body), assigneeUserId: who.userId, status: "todo", createdBy: creator })
      .returning();
    await tx.insert(taskIssueLinks).values({
      organizationId: project.organizationId,
      taskId: task.id,
      repositoryId,
      origin: "imported",
      status: "linked",
      marker: randomUUID(),
      title: task.title,
      body: "",
      issueNumber: issue.number,
      issueUrl: issue.url,
      issueState: issue.state,
      assigneeLogin: who.login,
      syncedAt: app.now(),
    });
    if (by) await audit(tx, by, { action: "task.created", targetType: "task", targetId: task.publicId, after: { title: task.title, source: "github" } });
    return task.publicId;
  });
}

/**
 * 워커: issues 웹훅. 연결된 작업은 현재 값으로 맞추고, 연결이 없으면 가져오기 범위를 확인한다.
 * 저장소를 쓸 수 없으면 반영하지 않고 사유를 남긴다.
 */
export async function syncIssueEvent(app: App, repositoryId: number, issueNumber: number) {
  const links = await app.db.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.repositoryId, repositoryId), eq(taskIssueLinks.issueNumber, issueNumber), eq(taskIssueLinks.status, "linked")));
  for (const link of links) await refreshLink(app, link);
  if (links.length || !app.github) return links.length > 0;
  const importing = await app.db
    .select({ project: projects, link: projectRepositories })
    .from(projectRepositories)
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .where(and(eq(projectRepositories.repositoryId, repositoryId), isNull(projectRepositories.removedAt), ne(projectRepositories.issueImportMode, "off"), eq(projects.isActive, true)));
  if (!importing.length || !(await usableRepo(app.db, repositoryId))) return false;
  const context = await repoContext(app.db, repositoryId);
  const issue = await app.github.getIssue(context.installation.installationId, context.repo.fullName, issueNumber);
  if (!issue) return false;
  let any = false;
  for (const { project, link } of importing) {
    any = (await importIssue(app, project, { mode: link.issueImportMode, value: link.issueImportValue }, repositoryId, issue)) || any;
  }
  return any;
}

/** 다시 허용된 저장소: 연결된 이슈를 모두 다시 읽어 맞춘다. */
export async function resyncRepository(app: App, repositoryId: number) {
  const links = await app.db.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.repositoryId, repositoryId), eq(taskIssueLinks.status, "linked")));
  for (const link of links) await refreshLink(app, link);
  return links.length;
}

// ── 가져오기(워커) ──────────────────────────────────────────────

/** 워커: 저장소 연결의 범위를 켤 때 범위 안 열린 이슈를 한 번 가져온다(API 명세 23.1). */
export async function processIssueImport(app: App, projectPublicId: string, repositoryPublicId?: string) {
  if (!app.github) return 0;
  const [row] = await app.db
    .select({ project: projects, link: projectRepositories, repo: githubRepositories })
    .from(projectRepositories)
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .where(
      and(
        eq(projects.publicId, projectPublicId),
        isNull(projectRepositories.removedAt),
        repositoryPublicId ? eq(githubRepositories.publicId, repositoryPublicId) : eq(projectRepositories.isDefault, true),
      ),
    );
  if (!row || row.link.issueImportMode === "off") return 0;
  const usable = await usableRepo(app.db, row.repo.id);
  if (!usable) return 0;
  const scope = { mode: row.link.issueImportMode, value: row.link.issueImportValue };
  const list = await app.github.listIssues(usable.installation.installationId, usable.repo.fullName, scope.mode === "label" ? { label: scope.value! } : { milestone: scope.value! });
  let count = 0;
  for (const issue of list) if (await importIssue(app, row.project, scope, usable.repo.id, issue)) count++;
  return count;
}

// ── 작업 이슈 만들기(워커)와 복구 ──────────────────────────────

async function failLink(app: App, tx: Db, link: Link, status: "not_created" | "needs_review" | "queued", error: { kind: TransferError; message: string }) {
  await tx.update(taskIssueLinks).set({ status, errorKind: error.kind, errorMessage: error.message.slice(0, 500), updatedAt: app.now() }).where(eq(taskIssueLinks.id, link.id));
}

async function linkTo(app: App, tx: Db, link: Link, issue: GitHubIssue, by?: { userId: number; reason: string }) {
  const [linked] = await tx
    .update(taskIssueLinks)
    .set({
      status: "linked",
      issueNumber: issue.number,
      issueUrl: issue.url,
      issueState: issue.state,
      errorKind: null,
      errorMessage: null,
      ...(by ? { decidedBy: by.userId, decisionReason: by.reason } : {}),
      updatedAt: app.now(),
    })
    .where(eq(taskIssueLinks.id, link.id))
    .returning();
  await applyIssue(app, tx, linked, issue);
}

export async function processTaskIssue(app: App, linkPublicId: string) {
  const [found] = await app.db.select().from(taskIssueLinks).where(eq(taskIssueLinks.publicId, linkPublicId));
  if (!found) return "missing" as const;
  const started = await app.db.transaction(async (tx) => {
    const [link] = await tx.select().from(taskIssueLinks).where(eq(taskIssueLinks.id, found.id)).for("update");
    if (link.status !== "queued") return null;
    const usable = await usableRepo(tx, link.repositoryId);
    if (!app.github || !usable) {
      await failLink(app, tx, link, "not_created", { kind: "config", message: "저장소를 쓸 수 없습니다(설치·허용·접근 확인)." });
      return null;
    }
    const [updated] = await tx
      .update(taskIssueLinks)
      .set({ status: "in_progress", attempts: link.attempts + 1, lastAttemptAt: app.now(), updatedAt: app.now() })
      .where(eq(taskIssueLinks.id, link.id))
      .returning();
    return { link: updated, usable };
  });
  if (!started) return "skipped" as const;
  const { link, usable } = started;
  return createIssueOnce(app, usable, link, {
    linked: (issue) => app.db.transaction((tx) => linkTo(app, tx, link, issue)),
    failed: (status, error) => app.db.transaction((tx) => failLink(app, tx, link, status, error)),
  });
}

/** 진행 중으로 남은 작업 이슈를 확인 필요로 넘긴다. 이관과 같은 규칙이다(코드·상태 정의서 10.1·15.6). */
export async function sweepStaleTaskIssues(app: App) {
  const stale = staleCondition(app, taskIssueLinks);
  const rows = await app.db.select({ id: taskIssueLinks.id }).from(taskIssueLinks).where(stale).orderBy(asc(taskIssueLinks.lastAttemptAt), asc(taskIssueLinks.id)).limit(200);
  return moveStale(rows.map((row) => row.id), "작업 이슈", (id) =>
    app.db.transaction(async (tx) => {
      const [link] = await tx.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.id, id), stale)).for("update");
      if (!link) return false;
      await failLink(app, tx, link, "needs_review", { kind: "unknown", message: STALE_MESSAGE });
      return true;
    }),
  );
}

async function command(app: App, actor: Actor, taskPublicId: string, adminOnly: boolean, run: (tx: Tx, link: Link, task: Task) => Promise<void>) {
  await app.db.transaction(async (tx) => {
    const { task, project } = await findTask(tx, actor, taskPublicId, true);
    await assertWriter(tx, actor, project.id);
    if (adminOnly && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
    const link = (await activeLink(tx, task.id)) ?? (await latestLink(tx, task.id));
    if (!link) throw fail("RESOURCE_NOT_FOUND");
    const [locked] = await tx.select().from(taskIssueLinks).where(eq(taskIssueLinks.id, link.id)).for("update");
    await run(tx, locked, task);
  });
  return getTaskIssue(app, actor, taskPublicId);
}

export async function retryTaskIssue(app: App, actor: Actor, taskPublicId: string, requestId: string) {
  return command(app, actor, taskPublicId, false, async (tx, link, task) => {
    if (link.status !== "not_created" && link.status !== "needs_review") throw fail("INVALID_TRANSITION");
    if (link.status === "not_created" && (await activeLink(tx, task.id))) throw fail("INVALID_TRANSITION");
    await tx.update(taskIssueLinks).set({ status: "queued", errorKind: null, errorMessage: null, updatedAt: app.now() }).where(eq(taskIssueLinks.id, link.id));
    await app.queue.send(tx, GITHUB_TASK_ISSUE_QUEUE, { linkId: link.publicId });
    await audit(tx, { actor, requestId }, { action: "task_issue.retry", targetType: "task_issue_link", targetId: link.publicId });
  });
}

export async function reconcileTaskIssue(app: App, actor: Actor, taskPublicId: string, requestId: string) {
  const { task } = await findTask(app.db, actor, taskPublicId);
  const link = await activeLink(app.db, task.id);
  if (!link || link.status !== "needs_review") throw fail("INVALID_TRANSITION");
  const context = await repoContext(app.db, link.repositoryId);
  if (!app.github || !(await usableRepo(app.db, link.repositoryId))) throw invalid("repository", "NOT_ALLOWED");
  const found = await markedIssues(app, context, link.marker);
  return command(app, actor, taskPublicId, false, async (tx, locked) => {
    if (locked.status !== "needs_review") throw fail("INVALID_TRANSITION");
    if (found.length === 1) await linkTo(app, tx, locked, found[0]);
    else await failLink(app, tx, locked, "needs_review", { kind: "unknown", message: found.length ? duplicateMarkerMessage(found.length) : "식별표가 있는 이슈가 없습니다." });
    await audit(tx, { actor, requestId }, { action: "task_issue.reconcile", targetType: "task_issue_link", targetId: locked.publicId, after: { found: found.length } });
  });
}

export async function confirmTaskIssueNotCreated(app: App, actor: Actor, taskPublicId: string, reason: string, requestId: string) {
  return command(app, actor, taskPublicId, true, async (tx, link) => {
    if (link.status !== "needs_review") throw fail("INVALID_TRANSITION");
    await tx.update(taskIssueLinks).set({ status: "not_created", decidedBy: actor.userId, decisionReason: reason, updatedAt: app.now() }).where(eq(taskIssueLinks.id, link.id));
    await audit(tx, { actor, requestId }, { action: "task_issue.not_created", targetType: "task_issue_link", targetId: link.publicId, reason });
  });
}

export async function manualLinkTaskIssue(app: App, actor: Actor, taskPublicId: string, input: z.infer<typeof manualLinkInput>, requestId: string) {
  const { task } = await findTask(app.db, actor, taskPublicId);
  const link = await activeLink(app.db, task.id);
  if (!link || link.status !== "needs_review") throw fail("INVALID_TRANSITION");
  if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  const context = await repoContext(app.db, link.repositoryId);
  const issue = app.github ? await app.github.getIssue(context.installation.installationId, context.repo.fullName, input.issueNumber) : null;
  if (!issue) throw invalid("issueNumber", "NOT_ALLOWED");
  return command(app, actor, taskPublicId, true, async (tx, locked) => {
    if (locked.status !== "needs_review") throw fail("INVALID_TRANSITION");
    const [taken] = await tx
      .select({ id: taskIssueLinks.id })
      .from(taskIssueLinks)
      .where(and(eq(taskIssueLinks.repositoryId, locked.repositoryId), eq(taskIssueLinks.issueNumber, input.issueNumber), eq(taskIssueLinks.status, "linked")));
    if (taken) throw invalid("issueNumber", "DUPLICATE");
    await linkTo(app, tx, locked, issue, { userId: actor.userId, reason: input.reason });
    await audit(tx, { actor, requestId }, { action: "task_issue.manual_link", targetType: "task_issue_link", targetId: locked.publicId, reason: input.reason, after: { issueNumber: input.issueNumber } });
  });
}

// ── GitHub 계정 대응 ───────────────────────────────────────────

export async function listAccounts(app: App, actor: Actor) {
  const rows = await app.db
    .select({ login: githubAccounts.login, id: users.publicId, name: users.name })
    .from(githubAccounts)
    .innerJoin(users, eq(users.id, githubAccounts.userId))
    .where(eq(githubAccounts.organizationId, actor.organizationId))
    .orderBy(asc(githubAccounts.login));
  return rows.map((r) => ({ login: r.login, user: { id: r.id, name: r.name } }));
}

export async function replaceAccounts(app: App, actor: Actor, input: z.infer<typeof accountsInput>, requestId: string) {
  const items = input.items.map((i) => ({ login: i.login.toLowerCase(), userId: i.userId }));
  if (new Set(items.map((i) => i.login)).size !== items.length) throw invalid("items", "DUPLICATE");
  if (new Set(items.map((i) => i.userId)).size !== items.length) throw invalid("items", "DUPLICATE");
  await app.db.transaction(async (tx) => {
    const ids = items.length
      ? await tx
          .select({ id: users.id, publicId: users.publicId })
          .from(users)
          .where(and(eq(users.organizationId, actor.organizationId), inArray(users.publicId, items.map((i) => i.userId)), inArray(users.role, ["admin", "agent"])))
      : [];
    if (ids.length !== items.length) throw invalid("items", "NOT_ALLOWED");
    const byPublic = new Map(ids.map((u) => [u.publicId, u.id]));
    await tx.delete(githubAccounts).where(eq(githubAccounts.organizationId, actor.organizationId));
    if (items.length) await tx.insert(githubAccounts).values(items.map((i) => ({ organizationId: actor.organizationId, login: i.login, userId: byPublic.get(i.userId)! })));
    await audit(tx, { actor, requestId }, { action: "github_account.updated", targetType: "github_account", targetId: null, after: { count: items.length } });
  });
  return listAccounts(app, actor);
}
