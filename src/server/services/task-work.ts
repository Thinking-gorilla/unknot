import { and, eq, sql } from "drizzle-orm";
import { completionGaps, pendingHandoffs, type TaskWork, type WorkInput, type WorkRecord } from "@/lib/task-work";
import type { Actor } from "../auth/actor";
import type { App } from "../app";
import { projectMembers, taskIssueLinks, taskSources, tasks, taskWorkEvents, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import type { Db, Tx } from "./accounts";
import { activeLinks, usableRepo } from "./development";
import { notify } from "./notify";

type Task = typeof tasks.$inferSelect;

export async function workHistory(db: Db, taskId: number): Promise<WorkRecord[]> {
  const rows = await db.select({
    id: taskWorkEvents.publicId, author: users.name, createdAt: taskWorkEvents.createdAt, detail: taskWorkEvents.detail,
  }).from(taskWorkEvents).innerJoin(users, eq(users.id, taskWorkEvents.actorId))
    .where(eq(taskWorkEvents.taskId, taskId)).orderBy(taskWorkEvents.id);
  return rows.map(({ id, author, createdAt, detail }) => ({ id, author, createdAt: createdAt.toISOString(), ...detail }));
}

export async function taskWork(db: Db, actor: Actor, task: Task): Promise<TaskWork> {
  const events = await workHistory(db, task.id);
  const sources = await db.select({ url: taskSources.url, title: taskSources.title }).from(taskSources)
    .where(eq(taskSources.taskId, task.id)).orderBy(taskSources.url);
  const repositories = (await activeLinks(db, task.projectId)).map(({ repo }) => repo.fullName);
  return { viewer: actor.userPublicId, sources, events, repositories, missing: completionGaps(events) };
}

async function member(tx: Tx, projectId: number, publicId: string) {
  const [person] = await tx.select({ id: users.id, name: users.name }).from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), eq(users.publicId, publicId), eq(users.status, "active")));
  if (!person) throw invalid("to", "NOT_ALLOWED");
  return person;
}

export async function addSource(tx: Tx, task: Task, source: { url: string; title: string }) {
  const url = new URL(source.url);
  const github = url.host === "github.com";
  const canonical = github ? source.url.toLowerCase() : url.origin + url.pathname;
  if (github) {
    const [, owner, name, , number] = url.pathname.split("/");
    if (!Number.isInteger(Number(number)) || Number(number) > 2147483647) throw invalid("url", "INVALID_FORMAT");
    const link = (await activeLinks(tx, task.projectId)).find(({ repo }) => repo.fullName.toLowerCase() === (owner + "/" + name).toLowerCase());
    if (!link) throw fail("REPOSITORY_NOT_USABLE");
    await tx.execute(sql`select pg_advisory_xact_lock(${link.repo.id}, ${Number(number)})`);
    const [existing] = await tx.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.repositoryId, link.repo.id),
      eq(taskIssueLinks.issueNumber, Number(number)), eq(taskIssueLinks.status, "linked")));
    if (existing && existing.taskId !== task.id) throw invalid("url", "DUPLICATE");
  }
  const [added] = await tx.insert(taskSources).values({ taskId: task.id, projectId: task.projectId, url: canonical, title: source.title })
    .onConflictDoNothing().returning();
  if (!added) throw invalid("url", "DUPLICATE");
}

export async function recordWork(app: App, tx: Tx, actor: Actor, task: Task, projectId: string, action: WorkInput) {
  const events = await workHistory(tx, task.id);
  const pending = pendingHandoffs(events);
  const detail: typeof taskWorkEvents.$inferInsert["detail"] = { action };
  const changes: Partial<Task> = {};
  const repoName = "repo" in action ? action.repo : null;
  const target = repoName ? (await activeLinks(tx, task.projectId)).find(({ repo }) => repo.fullName === repoName) : null;
  if (repoName && !target) throw fail("REPOSITORY_NOT_USABLE");
  switch (action.kind) {
    case "attach":
      await addSource(tx, task, action);
      break;
    case "detach": {
      if (events.some(({ action: sent }, index) => sent.kind === "sending" && sent.url === action.url
        && !events.slice(index + 1).some(({ action: result }) => "entry" in result && result.entry === sent.entry && result.url === sent.url))) {
        throw fail("INVALID_TRANSITION");
      }
      const [removed] = await tx.delete(taskSources).where(and(eq(taskSources.taskId, task.id), eq(taskSources.url, action.url))).returning();
      if (!removed) throw fail("RESOURCE_NOT_FOUND");
      break;
    }
    case "review": {
      if (!app.github?.taskReview) throw fail("GITHUB_NOT_CONFIGURED");
      const usable = await usableRepo(tx, target?.repo.id ?? null);
      if (!usable) throw fail("REPOSITORY_NOT_USABLE");
      try {
        detail.review = await app.github.taskReview(usable.installation.installationId, action.repo, action.number);
      } catch {
        throw fail("GITHUB_LOOKUP_FAILED");
      }
      break;
    }
    case "qa": {
      const review = [...events].reverse().find((e) => e.action.kind === "review" && e.action.repo === action.repo)?.review;
      if (!review || review.sha !== action.sha || review.base !== action.before || action.sha === action.before) throw fail("PREVIEW_STALE");
      break;
    }
    case "handoff": {
      if (action.to === actor.userPublicId || pending.some((e) => e.action.kind === "handoff" && e.action.repo === action.repo)) {
        throw invalid("to", "NOT_ALLOWED");
      }
      const person = await member(tx, task.projectId, action.to);
      detail.recipient = person.name;
      await notify(app, tx, { kind: "task_assigned", organizationId: actor.organizationId, userIds: [person.id],
        actorUserId: actor.userId, taskId: task.id, detail: { projectId, taskId: task.publicId, title: "인계 요청 · " + task.title } });
      break;
    }
    case "decision": {
      const request = pending.find((e) => e.id === action.request)?.action;
      if (request?.kind !== "handoff" || request.to !== actor.userPublicId) throw fail("ACTION_NOT_ALLOWED");
      if (action.accepted && !request.repo) changes.assigneeUserId = actor.userId;
      break;
    }
    case "sending":
    case "not_sent":
    case "posted": {
      const entry = events.find((e) => e.id === action.entry);
      if (!entry || !["log", "solution"].includes(entry.action.kind)) throw fail("RESOURCE_NOT_FOUND");
      const last = [...events].reverse().find(({ action: prior }) =>
        "entry" in prior && prior.entry === action.entry && prior.url === action.url);
      if (action.kind === "sending") {
        if (last && last.action.kind !== "not_sent") throw invalid("entry", "DUPLICATE");
      } else if (last?.action.kind !== "sending") throw fail("INVALID_TRANSITION");
      const [source] = await tx.select().from(taskSources).where(and(eq(taskSources.taskId, task.id), eq(taskSources.url, action.url)));
      if (!source) throw fail("RESOURCE_NOT_FOUND");
      break;
    }
  }
  const [record] = await tx.insert(taskWorkEvents).values({ taskId: task.id, actorId: actor.userId, detail }).returning();
  const gaps = completionGaps([...events, { ...detail, author: actor.name, createdAt: record.createdAt.toISOString(), id: record.publicId }]);
  if (gaps.length && task.status === "done") Object.assign(changes, { status: "in_progress", progress: 99 });
  return changes;
}
