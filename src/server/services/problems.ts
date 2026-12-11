import { and, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { problems, problemTasks, problemTickets, projects, tasks, ticketEvents, tickets, users, type ProblemStatus } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { ticketScope } from "./scope";
import { findVisible, ticketNumber } from "./tickets";

/** 문제 기록(코드·상태 정의서 16.3, API 명세 20.3). */

export const PROBLEM_STATUSES = ["pending", "investigating", "known_error", "resolved"] as const;
const NO_ID = "00000000-0000-0000-0000-000000000000";
const numberOf = (n: number) => `PRB-${n}`;

type Problem = typeof problems.$inferSelect;

export const problemInput = z.strictObject({ title: text(200), service: text(100), symptom: bodyText(10000), ownerId: uuid.nullish() });
export const problemPatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: text(200).optional(),
  service: text(100).optional(),
  symptom: bodyText(10000).optional(),
  cause: bodyText(10000).nullable().optional(),
  status: z.enum(PROBLEM_STATUSES).optional(),
  ownerId: uuid.nullable().optional(),
});

function assertStaff(actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
}

async function ownerIdOf(db: Db, actor: Actor, publicId: string | null | undefined) {
  if (!publicId) return null;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.publicId, publicId), eq(users.organizationId, actor.organizationId), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])));
  if (!row) throw invalid("ownerId", "NOT_ALLOWED");
  return row.id;
}

async function findProblem(db: Db, actor: Actor, publicId: string, lock = false) {
  assertStaff(actor);
  const select = db
    .select()
    .from(problems)
    .where(and(eq(problems.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(problems.organizationId, actor.organizationId)));
  const [row] = lock ? await select.for("update") : await select;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

async function summaryOf(db: Db, problem: Problem) {
  const [owner] = problem.ownerUserId ? await db.select({ id: users.publicId, name: users.name }).from(users).where(eq(users.id, problem.ownerUserId)) : [];
  const [t] = await db.select({ n: count() }).from(problemTickets).where(eq(problemTickets.problemId, problem.id));
  const [k] = await db.select({ n: count() }).from(problemTasks).where(eq(problemTasks.problemId, problem.id));
  return {
    id: problem.publicId,
    number: numberOf(problem.number),
    title: problem.title,
    service: problem.service,
    status: problem.status,
    owner: owner ?? null,
    ticketCount: t.n,
    taskCount: k.n,
    updatedAt: iso(problem.updatedAt),
  };
}

async function detailOf(app: App, actor: Actor, problem: Problem) {
  const [creator] = await app.db.select({ name: users.name }).from(users).where(eq(users.id, problem.createdBy));
  const linked = await app.db
    .select({ ticket: tickets, linkedAt: problemTickets.linkedAt })
    .from(problemTickets)
    .innerJoin(tickets, eq(tickets.id, problemTickets.ticketId))
    .where(eq(problemTickets.problemId, problem.id))
    .orderBy(problemTickets.linkedAt);
  const visibleIds = linked.length
    ? new Set(
        (
          await app.db
            .select({ id: tickets.id })
            .from(tickets)
            .where(and(inArray(tickets.id, linked.map((l) => l.ticket.id)), await ticketScope(app.db, actor)))
        ).map((r) => r.id),
      )
    : new Set<number>();
  const visible = linked.filter((l) => visibleIds.has(l.ticket.id));
  // 작업은 같은 조직의 직원이면 모두 볼 수 있다(API 명세 13.7). 다른 조직 작업은 연결할 수 없다.
  const taskRows = await app.db
    .select({ task: tasks, projectId: projects.publicId, assignee: users.name, linkedAt: problemTasks.linkedAt })
    .from(problemTasks)
    .innerJoin(tasks, eq(tasks.id, problemTasks.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, tasks.assigneeUserId))
    .where(eq(problemTasks.problemId, problem.id))
    .orderBy(problemTasks.linkedAt);
  return {
    ...(await summaryOf(app.db, problem)),
    symptom: problem.symptom,
    cause: problem.cause,
    version: problem.version,
    resolvedAt: iso(problem.resolvedAt),
    createdBy: { name: creator?.name ?? "" },
    createdAt: iso(problem.createdAt),
    tickets: visible.map(({ ticket, linkedAt }) => ({
      id: ticket.publicId,
      number: ticketNumber(ticket.number),
      title: ticket.title,
      status: ticket.status,
      channel: ticket.channel,
      linkedAt: iso(linkedAt),
    })),
    hiddenTickets: linked.length - visible.length,
    tasks: taskRows.map(({ task, projectId, assignee, linkedAt }) => ({
      id: task.publicId,
      projectId,
      title: task.title,
      status: task.status,
      assignee: assignee ? { name: assignee } : null,
      dueDate: task.dueDate,
      linkedAt: iso(linkedAt),
    })),
    hiddenTasks: 0,
  };
}

export async function listProblems(
  app: App,
  actor: Actor,
  query: { q: string | null; status: string | null; ownerId: string | null; service: string | null; limit: number; cursor: string | null },
) {
  assertStaff(actor);
  if (query.status && !(PROBLEM_STATUSES as readonly string[]).includes(query.status)) throw invalid("status", "NOT_ALLOWED");
  let ownerCondition;
  if (query.ownerId) {
    const [owner] = await app.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.publicId, uuid.safeParse(query.ownerId).data ?? NO_ID), eq(users.organizationId, actor.organizationId)));
    ownerCondition = eq(problems.ownerUserId, owner?.id ?? 0);
  }
  const q = query.q?.trim();
  const numberMatch = q?.match(/^(?:PRB-)?(\d{1,9})$/i);
  const rows = await app.db
    .select({ row: problems, cursorTime: cursorTime(problems.updatedAt), cursorId: problems.id })
    .from(problems)
    .where(
      and(
        eq(problems.organizationId, actor.organizationId),
        query.status ? eq(problems.status, query.status as ProblemStatus) : undefined,
        query.service ? eq(problems.service, query.service) : undefined,
        ownerCondition,
        q ? or(ilike(problems.title, `%${q.replace(/[%_\\]/g, "\\$&")}%`), numberMatch ? eq(problems.number, Number(numberMatch[1])) : undefined) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, problems.updatedAt, problems.id),
      ),
    )
    .orderBy(desc(problems.updatedAt), desc(problems.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: await Promise.all(page.items.map(({ row }) => summaryOf(app.db, row))), nextCursor: page.nextCursor };
}

export async function createProblem(app: App, actor: Actor, input: z.infer<typeof problemInput>, requestId: string) {
  assertStaff(actor);
  const row = await app.db.transaction(async (tx) => {
    // 조직별 번호는 잠금 아래에서 다음 값을 고른다.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('problems'), ${actor.organizationId})`);
    const [last] = await tx.select({ n: sql<number>`coalesce(max(${problems.number}), 0)::int` }).from(problems).where(eq(problems.organizationId, actor.organizationId));
    const [created] = await tx
      .insert(problems)
      .values({
        organizationId: actor.organizationId,
        number: last.n + 1,
        title: input.title,
        service: input.service,
        symptom: input.symptom,
        ownerUserId: await ownerIdOf(tx, actor, input.ownerId),
        createdBy: actor.userId,
      })
      .returning();
    await audit(tx, { actor, requestId }, { action: "problem.created", targetType: "problem", targetId: created.publicId, after: { title: created.title, service: created.service } });
    return created;
  });
  return detailOf(app, actor, row);
}

export async function getProblem(app: App, actor: Actor, publicId: string) {
  return detailOf(app, actor, await findProblem(app.db, actor, publicId));
}

export async function updateProblem(app: App, actor: Actor, publicId: string, input: z.infer<typeof problemPatch>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const problem = await findProblem(tx, actor, publicId, true);
    if (problem.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    const status = input.status ?? problem.status;
    const cause = input.cause !== undefined ? input.cause : problem.cause;
    if ((status === "known_error" || status === "resolved") && !cause) throw invalid("cause", "REQUIRED");
    const set: Partial<Problem> = { version: problem.version + 1, updatedAt: app.now(), status, cause };
    if (input.title !== undefined) set.title = input.title;
    if (input.service !== undefined) set.service = input.service;
    if (input.symptom !== undefined) set.symptom = input.symptom;
    if (input.ownerId !== undefined) set.ownerUserId = await ownerIdOf(tx, actor, input.ownerId);
    if (status !== problem.status) set.resolvedAt = status === "resolved" ? app.now() : null;
    const [updated] = await tx.update(problems).set(set).where(eq(problems.id, problem.id)).returning();
    await audit(tx, { actor, requestId }, {
      action: "problem.updated",
      targetType: "problem",
      targetId: problem.publicId,
      before: { status: problem.status, cause: problem.cause, ownerUserId: problem.ownerUserId },
      after: { status: updated.status, cause: updated.cause, ownerUserId: updated.ownerUserId },
    });
    return updated;
  });
  return detailOf(app, actor, row);
}

const touch = (db: Db, app: App, problem: Problem) => db.update(problems).set({ updatedAt: app.now() }).where(eq(problems.id, problem.id));

/** 티켓 연결. 요청자가 볼 수 있는 티켓만(16.3). 같은 연결은 그대로 성공. */
export async function linkTicket(app: App, actor: Actor, problemPublicId: string, ticketPublicId: string, linked: boolean, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const problem = await findProblem(tx, actor, problemPublicId, true);
    if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
    const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId), tx);
    const where = and(eq(problemTickets.problemId, problem.id), eq(problemTickets.ticketId, ticket.id));
    const [existing] = await tx.select().from(problemTickets).where(where);
    if (linked && !existing) {
      await tx.insert(problemTickets).values({ problemId: problem.id, ticketId: ticket.id, linkedBy: actor.userId });
    } else if (!linked && existing) {
      await tx.delete(problemTickets).where(where);
    } else {
      return problem;
    }
    await tx.insert(ticketEvents).values({
      ticketId: ticket.id,
      kind: linked ? "problem_linked" : "problem_unlinked",
      isPublic: false,
      actorUserId: actor.userId,
      detail: { problemId: problem.publicId, number: numberOf(problem.number) },
    });
    await touch(tx, app, problem);
    await audit(tx, { actor, requestId }, { action: linked ? "problem.ticket_linked" : "problem.ticket_unlinked", targetType: "problem", targetId: problem.publicId, after: { ticketId: ticket.publicId } });
    return problem;
  });
  return detailOf(app, actor, row);
}

/** 재발 방지 작업 연결. 같은 조직의 작업만. */
export async function linkTask(app: App, actor: Actor, problemPublicId: string, taskPublicId: string, linked: boolean, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const problem = await findProblem(tx, actor, problemPublicId, true);
    const [task] = await tx
      .select({ id: tasks.id, publicId: tasks.publicId })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(tasks.publicId, uuid.safeParse(taskPublicId).data ?? NO_ID), eq(projects.organizationId, actor.organizationId)));
    if (!task) throw fail("RESOURCE_NOT_FOUND");
    const where = and(eq(problemTasks.problemId, problem.id), eq(problemTasks.taskId, task.id));
    const [existing] = await tx.select().from(problemTasks).where(where);
    if (linked && !existing) await tx.insert(problemTasks).values({ problemId: problem.id, taskId: task.id, linkedBy: actor.userId });
    else if (!linked && existing) await tx.delete(problemTasks).where(where);
    else return problem;
    await touch(tx, app, problem);
    await audit(tx, { actor, requestId }, { action: linked ? "problem.task_linked" : "problem.task_unlinked", targetType: "problem", targetId: problem.publicId, after: { taskId: task.publicId } });
    return problem;
  });
  return detailOf(app, actor, row);
}
