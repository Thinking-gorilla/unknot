import { and, eq, sql } from "drizzle-orm";
import { completionGaps, evidenceOf, ownPull, pendingHandoffs, type ReviewSnapshot, type TaskWork, type WorkInput, type WorkRecord } from "@/lib/task-work";
import type { Actor } from "../auth/actor";
import type { App } from "../app";
import { projectMembers, projects, taskIssueLinks, taskSources, tasks, taskWorkEvents, users } from "../db/schema";
import { fail, invalid, logError } from "../http/errors";
import { uuid } from "../http/input";
import type { Db, Tx } from "./accounts";
import { activeLinks, canWriteProject, usableRepo } from "./development";
import { notify } from "./notify";
import { projectScope } from "./scope";

type Task = typeof tasks.$inferSelect;

export async function workHistory(db: Db, taskId: number): Promise<WorkRecord[]> {
  const rows = await db.select({
    id: taskWorkEvents.publicId, author: users.name, authorId: users.publicId, createdAt: taskWorkEvents.createdAt, detail: taskWorkEvents.detail,
  }).from(taskWorkEvents).innerJoin(users, eq(users.id, taskWorkEvents.actorId))
    .where(eq(taskWorkEvents.taskId, taskId)).orderBy(taskWorkEvents.id);
  return rows.map(({ id, author, authorId, createdAt, detail }) => {
    const evidence = evidenceOf(detail.action);
    return { id, author, authorId, createdAt: createdAt.toISOString(), ...detail, ...(evidence ? { evidence } : {}) };
  });
}

type Review = Extract<WorkInput, { kind: "review" }>;
// 거래 밖에서 미리 읽은 PR 상태. 요청 객체에 묶어 두고, 기록할 때 한 번 꺼내 쓴다.
const fetched = new WeakMap<Review, ReviewSnapshot>();

async function readPull(app: App, installationId: number, action: Review) {
  if (!app.github?.taskReview) throw fail("GITHUB_NOT_CONFIGURED");
  try {
    return await app.github.taskReview(installationId, action.repo, action.number);
  } catch (error) {
    logError("[task-work] PR 조회 실패 " + action.repo + "#" + action.number, error);
    throw fail("GITHUB_LOOKUP_FAILED");
  }
}

/**
 * 기록에 필요한 외부 조회를 거래 밖에서 먼저 한다. updateTask를 부르기 전에 같은 work 객체로 부른다.
 * PR 기록(review)은 GitHub를 읽어야 한다. 작업 행을 잠근 거래 안에서 읽으면 응답이 올 때까지 잠금과 DB 연결을 붙잡는다.
 * 권한·버전·저장소 연결은 여기서 걸러 내기만 하고, 판정은 recordWork가 잠금 안에서 다시 한다.
 */
export async function prepareWork(app: App, actor: Actor, taskId: string, expectedVersion: number, work: WorkInput | undefined) {
  if (work?.kind !== "review" || !app.github?.taskReview || !uuid.safeParse(taskId).success) return;
  const [row] = await app.db.select({ task: tasks }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(eq(tasks.publicId, taskId), projectScope(actor)));
  if (!row || row.task.version !== expectedVersion || !await canWriteProject(app.db, actor, row.task.projectId)) return;
  const link = (await activeLinks(app.db, row.task.projectId)).find(({ repo }) => repo.fullName === work.repo);
  const usable = await usableRepo(app.db, link?.repo.id ?? null);
  if (!usable) return;
  fetched.set(work, await readPull(app, usable.installation.installationId, work));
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
      // 저장소 연결은 잠금 안에서 다시 확인한다(위의 activeLinks와 이 줄). PR 상태는 prepareWork가 미리 읽어 둔 값을 쓴다.
      const usable = await usableRepo(tx, target?.repo.id ?? null);
      if (!usable) throw fail("REPOSITORY_NOT_USABLE");
      // 미리 읽지 않은 호출(prepareWork를 거치지 않은 경로)은 예전처럼 여기서 읽는다.
      const review = fetched.get(action) ?? await readPull(app, usable.installation.installationId, action);
      fetched.delete(action);
      // 다른 PR의 승인·병합으로 완료 조건을 채우지 못하게, 이 작업의 전용 브랜치에서 연 PR만 받는다.
      if (!ownPull(review, task.publicId)) throw invalid("number", "NOT_ALLOWED");
      detail.review = review;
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
