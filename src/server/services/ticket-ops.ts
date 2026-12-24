import { and, asc, eq, gt, ilike, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { TICKET_WORK_PHASES } from "@/lib/ticket-work";
import type { App } from "../app";
import { denyToken, isCustomerRole, isStaff, requireScope, type Actor } from "../auth/actor";
import {
  customers,
  cycles,
  githubTransfers,
  messageMentions,
  organizations,
  projects,
  pullRequestLinks,
  replyDrafts,
  requestKeys,
  resolutionPolicies,
  serviceSubtypes,
  tasks,
  teamMembers,
  teams,
  ticketDispositions,
  ticketEvents,
  ticketMessages,
  ticketParticipants,
  ticketSatisfaction,
  tickets,
  timeEntries,
  users,
  type DispositionReason,
  type MessagePurpose,
  type MessageVia,
  type TicketEventKind,
  type TicketStatus,
} from "../db/schema";
import { fail, invalid, logError } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { handlersOf, notify, participantIds } from "./notify";
import { iso } from "./paging";
import { ticketScope } from "./scope";
import {
  attachUploads,
  detailOf,
  dispositionView,
  findVisible,
  isOwner,
  isRequesterSide,
  MAX_ATTACHMENTS,
  requestHashOf,
  TICKET_TYPES,
  withUploads,
} from "./tickets";
import { syncDeadlines } from "./sla";
import { IMPACTS, priorityOf, URGENCIES } from "./triage";
import { enqueueTriage, triageEnabled } from "./triage-run";
import { bumpChangeSet, canWriteProject, readinessOf, resolutionPath } from "./development";
import { assertApproved, ensureApproval, rejectedRequest } from "./approvals";
import { syncOla } from "./ola";
import { primaryOf } from "./relations";


type Ticket = typeof tickets.$inferSelect;

export const MAX_MENTIONS = 10;
const DAY_MS = 86_400_000;

// ── 입력 ────────────────────────────────────────────────────────

const idOrNull = uuid.nullable().optional();

export const updateTicketInput = z.strictObject({
  expectedVersion: z.number().int().min(1),
  type: z.enum(TICKET_TYPES).optional(),
  subtype: text(30).nullable().optional(),
  urgency: z.enum(URGENCIES).optional(),
  impact: z.enum(IMPACTS).optional(),
  teamId: idOrNull,
  assigneeId: idOrNull,
  projectId: idOrNull,
  cycleId: idOrNull,
  taskId: idOrNull,
  estimatedMinutes: z.number().int().min(1).max(1_000_000).nullable().optional(),
});

export const messageInput = z.strictObject({
  visibility: z.enum(["public", "internal"]),
  body: bodyText(20000),
  mentions: z.array(uuid).max(MAX_MENTIONS).optional(),
  attachments: z.array(z.strictObject({ uploadId: uuid })).max(MAX_ATTACHMENTS).optional(),
});

export const TRANSITION_ACTIONS = ["start", "wait", "resume", "resolve", "close", "confirm", "reopen", "dismiss_reopen_request"] as const;
export type TransitionAction = (typeof TRANSITION_ACTIONS)[number];
export const transitionInput = z.strictObject({
  action: z.enum(TRANSITION_ACTIONS),
  expectedVersion: z.number().int().min(1),
  message: bodyText(20000).optional(),
  /** 해결 때 고객용 반영 버전(API 명세 15.4). */
  releasedVersion: text(100).optional(),
});

export const participantInput = z.strictObject({ userId: uuid });
export const draftInput = z.strictObject({ body: bodyText(20000) });
export const approveDraftInput = z.strictObject({ body: bodyText(20000).optional() });
const workDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const timeEntryInput = z.strictObject({ workDate, minutes: z.number().int().min(1).max(1440), note: text(500), phase: z.enum(TICKET_WORK_PHASES).nullish() });
export const timeEntryPatch = z.strictObject({
  workDate: workDate.optional(),
  minutes: z.number().int().min(1).max(1440).optional(),
  note: text(500).optional(),
  phase: z.enum(TICKET_WORK_PHASES).nullish(),
});

// ── 공통 ────────────────────────────────────────────────────────

async function lockTicket(app: App, tx: Tx, actor: Actor, publicId: string) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  return findVisible(app, actor, eq(tickets.publicId, publicId), tx, true);
}

async function orgOf(db: Db, organizationId: number) {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  return org;
}

function checkVersion(ticket: Ticket, expected: number) {
  if (ticket.version !== expected) throw fail("VERSION_CONFLICT");
}

async function save(tx: Tx, app: App, ticket: Ticket, set: Partial<Ticket>) {
  const [row] = await tx
    .update(tickets)
    .set({ ...set, version: sql`${tickets.version} + 1`, updatedAt: app.now() })
    .where(eq(tickets.id, ticket.id))
    .returning();
  // 기한 맞추기(코드·상태 정의서 14.2). 상태·우선순위·첫 응답은 모두 이 함수를 지난다.
  await syncDeadlines(app, tx, ticket, row);
  // 팀 OLA 구간(코드·상태 정의서 18.4). 같은 팀 안의 담당자 변경은 구간을 만들지 않는다.
  await syncOla(app, tx, row);
  // 접수 상태에서 승인 대상 세부 유형으로 재분류되면 승인 요청을 만든다(18.5).
  if (row.subtypeId !== ticket.subtypeId && row.status === "new") await ensureApproval(app, tx, row);
  return row;
}

async function event(tx: Tx, ticket: Ticket, actor: Actor | null, kind: TicketEventKind, detail: Record<string, unknown> | null = null, isPublic = false) {
  await tx.insert(ticketEvents).values({ ticketId: ticket.id, kind, isPublic, actorUserId: actor?.userId ?? null, detail: detail ?? {} });
}

/** 답변 대기 구간을 끝낸다. 진행 중인 구간을 합계에 더하고 대기 표지를 지운다. */
function leaveWaiting(ticket: Ticket, now: Date): Partial<Ticket> {
  if (!ticket.waitingSince) return {};
  return {
    waitingSeconds: ticket.waitingSeconds + Math.max(0, Math.round((now.getTime() - ticket.waitingSince.getTime()) / 1000)),
    waitingSince: null,
    reminderSentAt: null,
  };
}

async function insertMessage(
  tx: Tx,
  ticket: Ticket,
  input: { authorUserId: number | null; visibility: "public" | "internal"; purpose: MessagePurpose; body: string; via: MessageVia },
) {
  const [message] = await tx
    .insert(ticketMessages)
    .values({ ticketId: ticket.id, ...input })
    .returning();
  return message;
}

/** 직원의 공개 글을 요청자와 참여자(계정 없는 요청자는 회신 이메일)에게 알린다. */
async function noticeRequesters(
  app: App,
  tx: Tx,
  ticket: Ticket,
  actor: Actor | null,
  kind: "public_reply" | "resolved" | "waiting_reminder" | "closed_no_response",
  excerpt?: string,
  extra: Record<string, unknown> = {},
) {
  await notify(app, tx, {
    kind,
    organizationId: ticket.organizationId,
    userIds: await participantIds(tx, ticket.id),
    actorUserId: actor?.userId ?? null,
    ticket,
    replyEmail: ticket.requesterContact === "email" ? ticket.replyEmail : null,
    detail: { ...(excerpt ? { excerpt: excerpt.slice(0, 500) } : {}), ...extra },
  });
}

/** 같은 계정·같은 키의 요청을 직렬화하고 이전 결과를 찾는다. */
async function replayOf(tx: Tx, actor: Actor, key: string, hash: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`request:${actor.userId}:${key}`}, 0))`);
  const [row] = await tx.select().from(requestKeys).where(and(eq(requestKeys.userId, actor.userId), eq(requestKeys.idempotencyKey, key)));
  if (row && row.requestHash !== hash) throw fail("IDEMPOTENCY_CONFLICT");
  return row ?? null;
}

const viewOf = async (app: App, actor: Actor, ticketId: number) => detailOf(app, actor, await findVisible(app, actor, eq(tickets.id, ticketId)));

// ── 분류·배정·연결 ──────────────────────────────────────────────

/** 이 프로젝트를 바꿀 수 있는지: 관리자 또는 프로젝트 구성원(API 명세 13.7). */
/** 담당자로 정할 수 있는지: 같은 조직의 활성 관리자·담당자이고 그 티켓을 볼 수 있어야 한다. */
async function assignable(tx: Db, organizationId: number, publicId: string, ticket: Ticket) {
  const [user] = await tx
    .select()
    .from(users)
    .where(and(eq(users.publicId, publicId), eq(users.organizationId, organizationId), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])));
  if (!user) return null;
  const viewer = { userId: user.id, organizationId, role: user.role, customerId: null, allCustomers: user.allCustomers } as Actor;
  const [visible] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, ticket.id), await ticketScope(tx, viewer)));
  return visible ? user : null;
}

/** 바꾼 뒤 같은 트랜잭션에서 부르는 갈고리(분류 결정 기록 등). 바뀐 값이 없어도 부른다. */
export type UpdateHook = (tx: Tx, before: Ticket, set: Partial<Ticket>) => Promise<void>;

export async function updateTicket(
  app: App,
  actor: Actor,
  publicId: string,
  input: z.infer<typeof updateTicketInput>,
  requestId: string,
  hook?: UpdateHook,
) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    checkVersion(ticket, input.expectedVersion);
    const set: Partial<Ticket> = {};
    if (input.estimatedMinutes !== undefined) {
      if (ticket.status === "closed") throw fail("TICKET_CLOSED");
      set.estimatedMinutes = input.estimatedMinutes;
    }
    const events: [TicketEventKind, Record<string, unknown>][] = [];
    const now = app.now();

    // 유형과 세부 유형
    const type = input.type ?? ticket.type;
    if (input.type !== undefined || input.subtype !== undefined) {
      let subtypeId: number | null = null;
      if (type === "service_request") {
        const code = input.subtype ?? (input.type && input.type !== ticket.type ? "inquiry" : undefined);
        if (code === undefined) subtypeId = ticket.subtypeId;
        else {
          const [subtype] = await tx
            .select()
            .from(serviceSubtypes)
            .where(and(eq(serviceSubtypes.organizationId, actor.organizationId), eq(serviceSubtypes.code, code ?? "inquiry"), eq(serviceSubtypes.isActive, true)));
          if (!subtype) throw invalid("subtype", "NOT_ALLOWED");
          subtypeId = subtype.id;
        }
      } else if (input.subtype) throw invalid("subtype", "NOT_ALLOWED");
      if (type !== ticket.type || subtypeId !== ticket.subtypeId) {
        set.type = type;
        set.subtypeId = subtypeId;
      }
    }
    const urgency = input.urgency ?? ticket.urgency;
    const impact = input.impact ?? ticket.impact;
    if (urgency !== ticket.urgency || impact !== ticket.impact) {
      set.urgency = urgency;
      set.impact = impact;
      set.priority = priorityOf(urgency, impact);
    }
    if (set.type || set.urgency) {
      events.push([
        "classified",
        {
          from: { type: ticket.type, urgency: ticket.urgency, impact: ticket.impact, priority: ticket.priority },
          to: { type, urgency, impact, priority: priorityOf(urgency, impact) },
        },
      ]);
    }

    // 팀과 담당자
    let teamId = ticket.teamId;
    let assigneeId = ticket.assigneeUserId;
    if (input.teamId !== undefined) {
      if (input.teamId === null) teamId = null;
      else {
        const [team] = await tx.select().from(teams).where(and(eq(teams.publicId, input.teamId), eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true)));
        if (!team) throw invalid("teamId", "NOT_ALLOWED");
        teamId = team.id;
      }
    }
    if (input.assigneeId !== undefined) {
      if (input.assigneeId === null) assigneeId = null;
      else {
        const user = await assignable(tx, actor.organizationId, input.assigneeId, ticket);
        if (!user) throw invalid("assigneeId", "NOT_ALLOWED");
        assigneeId = user.id;
      }
    }
    if (teamId && assigneeId) {
      const [member] = await tx.select().from(teamMembers).where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, assigneeId)));
      if (!member) {
        // 팀만 바꿨으면 그 팀 구성원이 아닌 담당자를 비운다. 담당자를 직접 골랐으면 거절한다.
        if (input.assigneeId) throw invalid("assigneeId", "NOT_ALLOWED");
        assigneeId = null;
      }
    }
    if (teamId !== ticket.teamId || assigneeId !== ticket.assigneeUserId) {
      set.teamId = teamId;
      set.assigneeUserId = assigneeId;
      if (assigneeId && !ticket.firstAssignedAt) set.firstAssignedAt = now;
      events.push(["assigned", { from: { teamId: ticket.teamId, assigneeUserId: ticket.assigneeUserId }, to: { teamId, assigneeUserId: assigneeId } }]);
    }

    // 프로젝트·주기·작업
    let projectId = ticket.projectId;
    let cycleId = ticket.cycleId;
    let taskId = ticket.taskId;
    if (input.projectId !== undefined) {
      if (input.projectId === null) projectId = null;
      else {
        const [project] = await tx.select().from(projects).where(and(eq(projects.publicId, input.projectId), eq(projects.organizationId, actor.organizationId), eq(projects.isActive, true)));
        if (!project) throw invalid("projectId", "NOT_ALLOWED");
        if (!(await canWriteProject(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
        projectId = project.id;
      }
      if (projectId !== ticket.projectId) {
        const [child] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.parentTicketId, ticket.id)).limit(1);
        if (child) throw invalid("projectId", "NOT_ALLOWED");
        cycleId = null;
        taskId = null;
        events.push(["project_linked", { from: ticket.projectId, to: projectId }]);
      }
    }
    if (input.cycleId !== undefined) {
      if (input.cycleId === null) cycleId = null;
      else {
        if (!projectId) throw invalid("cycleId", "NOT_ALLOWED");
        const [cycle] = await tx.select().from(cycles).where(and(eq(cycles.publicId, input.cycleId), eq(cycles.projectId, projectId), eq(cycles.status, "open")));
        if (!cycle) throw invalid("cycleId", "NOT_ALLOWED");
        cycleId = cycle.id;
      }
    }
    if (input.taskId !== undefined) {
      if (input.taskId === null) taskId = null;
      else {
        if (!projectId) throw invalid("taskId", "NOT_ALLOWED");
        const [task] = await tx.select().from(tasks).where(and(eq(tasks.publicId, input.taskId), eq(tasks.projectId, projectId)));
        if (!task) throw invalid("taskId", "NOT_ALLOWED");
        taskId = task.id;
      }
    }
    if ((input.cycleId !== undefined || input.taskId !== undefined) && projectId && !(await canWriteProject(tx, actor, projectId))) {
      throw fail("ACTION_NOT_ALLOWED");
    }
    if (projectId !== ticket.projectId) set.projectId = projectId;
    if (cycleId !== ticket.cycleId) {
      set.cycleId = cycleId;
      events.push(["cycle_changed", { from: ticket.cycleId, to: cycleId }]);
    }
    if (taskId !== ticket.taskId) {
      set.taskId = taskId;
      events.push(["task_linked", { from: ticket.taskId, to: taskId }]);
    }

    if (hook) await hook(tx, ticket, set);
    if (Object.keys(set).length === 0) return ticket.id;
    const updated = await save(tx, app, ticket, set);
    if (set.projectId && set.projectId !== ticket.projectId && await triageEnabled(app, tx, updated)) {
      await enqueueTriage(app, tx, updated, `project:${updated.version}`, null);
    }
    for (const [kind, detail] of events) await event(tx, ticket, actor, kind, detail);
    await audit(tx, { actor, requestId }, { action: "ticket.updated", targetType: "ticket", targetId: ticket.publicId, before: pick(ticket, set), after: set });
    if (set.assigneeUserId) {
      await notify(app, tx, { kind: "ticket_assigned", organizationId: ticket.organizationId, userIds: [set.assigneeUserId], actorUserId: actor.userId, ticket: updated, detail: {} });
    }
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

const pick = (row: Record<string, unknown>, keys: Record<string, unknown>) => Object.fromEntries(Object.keys(keys).map((k) => [k, row[k]]));

// ── 답변·메모 ───────────────────────────────────────────────────

/** 멘션할 수 있는 사람만 남긴다. 내부 메모는 직원만, 공개 글은 그 티켓을 볼 수 있는 사람만. */
async function mentionTargets(tx: Tx, actor: Actor, ticket: Ticket, ids: string[], visibility: "public" | "internal") {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(users)
    .where(and(inArray(users.publicId, ids), eq(users.organizationId, actor.organizationId), eq(users.status, "active")));
  if (rows.length !== new Set(ids).size) throw invalid("mentions", "NOT_ALLOWED");
  for (const user of rows) {
    if (visibility === "internal" && !isStaff(user.role)) throw invalid("mentions", "NOT_ALLOWED");
    const viewer = { userId: user.id, organizationId: user.organizationId, role: user.role, customerId: user.customerId, allCustomers: user.allCustomers } as Actor;
    const [ok] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, ticket.id), await ticketScope(tx, viewer)));
    if (!ok) throw invalid("mentions", "NOT_ALLOWED");
  }
  return rows.map((r) => r.id);
}

export async function addMessage(app: App, actor: Actor, publicId: string, input: z.infer<typeof messageInput>, key: string, requestId: string) {
  const staff = isStaff(actor.role);
  if (input.visibility === "internal" && !staff) throw invalid("visibility", "NOT_ALLOWED");
  if (actor.token) {
    // 직원 토큰은 공개 답변을 직접 남기지 못한다. 초안을 쓴다(API 명세 10.3).
    if (input.visibility === "public" && staff) await denyToken(app, actor, "public_reply");
    await requireScope(app, actor, [input.visibility === "internal" ? "notes:write" : "tickets:write"]);
  }
  const hash = requestHashOf({ ticket: publicId, ...input, mentions: input.mentions ?? [], attachments: (input.attachments ?? []).map((a) => a.uploadId) });
  // 첨부는 트랜잭션 밖에서 확인·복사한다(티켓 행 잠금을 쥔 채 저장소를 기다리지 않는다).
  const owner = { userId: actor.userId };
  const result = await withUploads(app, { organizationId: actor.organizationId, ticketPublicId: publicId }, input.attachments ?? [], owner, (prepared) => app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    const replay = await replayOf(tx, actor, key, hash);
    if (replay) {
      const [message] = await tx.select().from(ticketMessages).where(eq(ticketMessages.id, replay.messageId!));
      return { created: false, ticketId: ticket.id, messageId: message.publicId };
    }
    const now = app.now();
    const requesterSide = !staff && (await isRequesterSide(tx, actor, ticket));
    if (!staff && !requesterSide) throw fail("ACTION_NOT_ALLOWED");
    let purpose: MessagePurpose = input.visibility === "internal" ? "note" : "reply";
    const set: Partial<Ticket> = {};
    const after: (() => Promise<void>)[] = [];

    if (ticket.status === "closed" && input.visibility === "public") {
      if (staff) throw fail("TICKET_CLOSED");
      const org = await orgOf(tx, ticket.organizationId);
      if (!ticket.closedAt || now.getTime() - ticket.closedAt.getTime() > org.reopenRequestDays * DAY_MS) throw fail("TICKET_CLOSED");
      purpose = "reopen_request";
      set.reopenRequestedAt = now;
      after.push(async () => {
        await event(tx, ticket, actor, "reopen_requested");
        await notify(app, tx, { kind: "reopen_requested", organizationId: ticket.organizationId, userIds: await handlersOf(tx, ticket, true), actorUserId: actor.userId, ticket, detail: {} });
      });
    } else if (requesterSide) {
      if (ticket.status === "waiting_for_requester") {
        Object.assign(set, { status: "in_progress" as TicketStatus }, leaveWaiting(ticket, now));
        after.push(() => event(tx, ticket, actor, "status_changed", { from: ticket.status, to: "in_progress", action: "requester_reply" }, true));
      }
      after.push(async () =>
        notify(app, tx, { kind: "requester_replied", organizationId: ticket.organizationId, userIds: await handlersOf(tx, ticket), actorUserId: actor.userId, ticket, detail: {} }),
      );
    } else if (input.visibility === "public") {
      if (!ticket.firstResponseAt) set.firstResponseAt = now;
      after.push(() => noticeRequesters(app, tx, ticket, actor, "public_reply", input.body));
    }

    const mentioned = await mentionTargets(tx, actor, ticket, input.mentions ?? [], input.visibility);
    const message = await insertMessage(tx, ticket, { authorUserId: actor.userId, visibility: input.visibility, purpose, body: input.body, via: actor.via });
    if (mentioned.length) {
      await tx.insert(messageMentions).values(mentioned.map((userId) => ({ messageId: message.id, userId })));
      await notify(app, tx, { kind: "mentioned", organizationId: ticket.organizationId, userIds: mentioned, actorUserId: actor.userId, ticket, detail: { by: actor.name } });
    }
    await attachUploads(app, tx, ticket, prepared, owner, { messageId: message.id, visibility: input.visibility });
    await save(tx, app, ticket, set);
    for (const step of after) await step();
    await tx.insert(requestKeys).values({ userId: actor.userId, idempotencyKey: key, requestHash: hash, messageId: message.id });
    await audit(tx, { actor, requestId }, { action: input.visibility === "internal" ? "ticket.note_added" : "ticket.replied", targetType: "ticket", targetId: ticket.publicId, after: { message: message.publicId, purpose } });
    return { created: true, ticketId: ticket.id, messageId: message.publicId };
  }));
  const ticket = await viewOf(app, actor, result.ticketId);
  return { created: result.created, message: ticket.messages.find((m) => m.id === result.messageId) ?? null, ticket };
}

/**
 * 메일 답장을 공개 답변으로 붙인다(코드·상태 정의서 13.3). 호출한 쪽이 티켓을 잠그고 발신자를 확인한 뒤 같은 트랜잭션에서 부른다.
 * 답변 대기면 처리 중으로, 해결이면 미해결로 보아 처리 중으로 되돌린다. 종료된 티켓은 부르지 않는다(보류).
 */
export async function addEmailReply(app: App, tx: Tx, ticket: Ticket, authorUserId: number | null, body: string) {
  if (ticket.status === "closed") throw fail("TICKET_CLOSED");
  const now = app.now();
  const set: Partial<Ticket> = {};
  const by = authorUserId ? ({ userId: authorUserId } as Actor) : null;
  let reopened = false;
  if (ticket.status === "waiting_for_requester") {
    Object.assign(set, { status: "in_progress" as TicketStatus }, leaveWaiting(ticket, now));
  } else if (ticket.status === "resolved") {
    reopened = true;
    Object.assign(set, { status: "in_progress" as TicketStatus, reopenRequestedAt: null, reopenCount: ticket.reopenCount + 1, releasedVersion: null });
    if ((await resolutionPath(tx, ticket.id)) === "code_change") await bumpChangeSet(tx, ticket.id, authorUserId, "reopened");
  }
  const message = await insertMessage(tx, ticket, { authorUserId, visibility: "public", purpose: reopened ? "reopen" : "reply", body, via: "email" });
  const updated = await save(tx, app, ticket, set);
  if (set.status) await event(tx, ticket, by, "status_changed", { from: ticket.status, to: set.status, action: reopened ? "reopen" : "requester_reply", via: "email" }, true);
  await notify(app, tx, {
    kind: "requester_replied",
    organizationId: ticket.organizationId,
    userIds: await handlersOf(tx, ticket, true),
    actorUserId: authorUserId,
    ticket: updated,
    detail: reopened ? { reopened: true } : {},
  });
  return message;
}

// ── 상태 전이 ───────────────────────────────────────────────────

const TRANSITIONS: Record<TransitionAction, { from: TicketStatus[]; to: TicketStatus; message?: boolean }> = {
  start: { from: ["new"], to: "in_progress" },
  wait: { from: ["in_progress"], to: "waiting_for_requester", message: true },
  resume: { from: ["waiting_for_requester"], to: "in_progress" },
  resolve: { from: ["in_progress", "waiting_for_requester"], to: "resolved", message: true },
  close: { from: ["resolved"], to: "closed" },
  confirm: { from: ["resolved"], to: "closed" },
  reopen: { from: ["resolved", "closed"], to: "in_progress", message: true },
  dismiss_reopen_request: { from: ["closed"], to: "closed", message: true },
};

export async function transitionTicket(app: App, actor: Actor, publicId: string, input: z.infer<typeof transitionInput>, requestId: string) {
  const { action } = input;
  if (actor.token) {
    const allowed: TransitionAction[] = isCustomerRole(actor.role) ? ["confirm", "reopen"] : ["start", "wait"];
    if (!allowed.includes(action)) await denyToken(app, actor, `transition.${action}`);
  }
  const rule = TRANSITIONS[action];
  if (rule.message && !input.message) throw invalid("message", "REQUIRED");
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    checkVersion(ticket, input.expectedVersion);
    const staff = isStaff(actor.role);
    const requesterSide = !staff && (await isRequesterSide(tx, actor, ticket));
    const owner = isOwner(actor, ticket);

    // 권한(FSD §8 권한 매트릭스, 코드·상태 정의서 9.3)
    const allowed =
      action === "start" || action === "wait" || action === "resume"
        ? staff
        : action === "resolve" || action === "close" || action === "dismiss_reopen_request"
          ? owner
          : action === "confirm"
            ? requesterSide
            : /* reopen */ owner || (requesterSide && ticket.status === "resolved");
    if (!allowed) throw fail("ACTION_NOT_ALLOWED");
    if (!rule.from.includes(ticket.status)) throw fail("INVALID_TRANSITION");
    if (action === "dismiss_reopen_request" && !ticket.reopenRequestedAt) throw fail("INVALID_TRANSITION");
    if (owner && ["resolve", "close", "reopen", "dismiss_reopen_request"].includes(action) && !ticket.assigneeUserId && !requesterSide) {
      throw invalid("assigneeId", "REQUIRED");
    }
    const path = action === "resolve" || action === "reopen" ? await resolutionPath(tx, ticket.id) : "normal";
    if (action === "resolve" && path === "pending") throw fail("TRANSFER_PENDING");
    // 코드 변경 티켓은 최신 QA 통과와 그 뒤 운영 반영 확인이 있어야 해결한다(코드·상태 정의서 11.1).
    if (action === "resolve" && path === "code_change") {
      const ready = await readinessOf(tx, ticket);
      if (!ready.deploy) throw fail("VERIFICATION_REQUIRED", { missing: ready.qa ? ["deploy"] : ["qa", "deploy"], repositories: ready.missing.map((r) => r.label) });
    }
    if (input.releasedVersion && action !== "resolve") throw invalid("releasedVersion", "NOT_ALLOWED");
    // 사전 승인 대기·거절 중에는 처리를 시작하지 않는다(코드·상태 정의서 18.5).
    if (action === "start") await assertApproved(tx, ticket.id);

    const now = app.now();
    const set: Partial<Ticket> = { status: rule.to };
    let message: { visibility: "public" | "internal"; purpose: MessagePurpose } | null = null;
    let notice: "public_reply" | "resolved" | null = null;
    switch (action) {
      case "start":
        if (!ticket.startedAt) set.startedAt = now;
        break;
      case "wait":
        Object.assign(set, { waitingSince: now, reminderSentAt: null });
        if (!ticket.firstResponseAt) set.firstResponseAt = now;
        message = { visibility: "public", purpose: "waiting" };
        notice = "public_reply";
        break;
      case "resume":
        Object.assign(set, leaveWaiting(ticket, now));
        break;
      case "resolve":
        Object.assign(set, leaveWaiting(ticket, now), { resolvedAt: now, releasedVersion: input.releasedVersion ?? null });
        if (!ticket.firstResponseAt) set.firstResponseAt = now;
        message = { visibility: "public", purpose: "resolution" };
        notice = "resolved";
        break;
      case "close":
        Object.assign(set, { closedAt: now, closeReason: "staff_closed" });
        break;
      case "confirm":
        Object.assign(set, { closedAt: now, closeReason: "confirmed" });
        break;
      case "reopen": {
        Object.assign(set, { closedAt: null, closeReason: null, reopenRequestedAt: null, reopenCount: ticket.reopenCount + 1, releasedVersion: null });
        // 다시 열린 코드 변경 티켓은 새 QA와 운영 반영 확인이 필요하다.
        if (path === "code_change") await bumpChangeSet(tx, ticket.id, actor.userId, "reopened");
        message = staff ? { visibility: "internal", purpose: "note" } : { visibility: "public", purpose: "reopen" };
        // 완료된 주기의 티켓을 재오픈하면 백로그로 옮긴다(API 명세 13.8).
        if (ticket.cycleId) {
          const [cycle] = await tx.select().from(cycles).where(eq(cycles.id, ticket.cycleId));
          if (cycle?.status === "completed") {
            set.cycleId = null;
            await event(tx, ticket, actor, "cycle_changed", { from: ticket.cycleId, to: null, reason: "reopened_after_cycle" });
          }
        }
        break;
      }
      case "dismiss_reopen_request":
        set.reopenRequestedAt = null;
        message = { visibility: "public", purpose: "reply" };
        notice = "public_reply";
        break;
    }
    const updated = await save(tx, app, ticket, set);
    if (message && input.message) {
      await insertMessage(tx, ticket, { authorUserId: actor.userId, ...message, body: input.message, via: actor.via });
    }
    if (rule.to !== ticket.status) {
      await event(tx, ticket, actor, "status_changed", { from: ticket.status, to: rule.to, action }, true);
    } else if (action === "dismiss_reopen_request") {
      await event(tx, ticket, actor, "reopen_request_dismissed");
    }
    if (notice) await noticeRequesters(app, tx, updated, actor, notice, input.message, notice === "resolved" && input.releasedVersion ? { releasedVersion: input.releasedVersion } : {});
    if (action === "reopen" && !staff) {
      await notify(app, tx, { kind: "requester_replied", organizationId: ticket.organizationId, userIds: await handlersOf(tx, ticket), actorUserId: actor.userId, ticket, detail: { reopened: true } });
    }
    await audit(tx, { actor, requestId }, { action: `ticket.${action}`, targetType: "ticket", targetId: ticket.publicId, before: { status: ticket.status }, after: { status: rule.to } });
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

// ── 배포 없는 처분(코드·상태 정의서 18.2, API 명세 22.2) ─────────

export const DISPOSITION_REASONS = ["already_fixed", "config_change", "duplicate", "cannot_reproduce", "approval_rejected", "withdrawn", "invalid"] as const;
const RESOLVING = new Set<DispositionReason>(["already_fixed", "config_change"]);
export const dispositionInput = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason: z.enum(DISPOSITION_REASONS),
  evidence: text(2000),
  customerMessage: bodyText(20000).optional(),
});

/** 병합된 연결 PR(제외하지 않은 것)이 있는지. 있으면 코드 변경 경로의 해결 조건을 따른다. */
async function hasMergedPull(tx: Tx, ticketId: number) {
  const [row] = await tx
    .select({ id: pullRequestLinks.id })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .where(and(eq(githubTransfers.ticketId, ticketId), eq(githubTransfers.status, "linked"), eq(pullRequestLinks.state, "merged"), isNull(pullRequestLinks.excludedAt)))
    .limit(1);
  return !!row;
}

export async function recordDisposition(app: App, actor: Actor, publicId: string, input: z.infer<typeof dispositionInput>, requestId: string) {
  const { reason } = input;
  if (reason === "invalid" && input.customerMessage) throw invalid("customerMessage", "NOT_ALLOWED");
  if (reason !== "invalid" && !input.customerMessage) throw invalid("customerMessage", "REQUIRED");
  const resolving = RESOLVING.has(reason);
  const result = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    checkVersion(ticket, input.expectedVersion);
    if (!isOwner(actor, ticket)) throw fail("ACTION_NOT_ALLOWED");
    const from: TicketStatus[] = resolving ? ["in_progress", "waiting_for_requester"] : ["new", "in_progress", "waiting_for_requester"];
    if (!from.includes(ticket.status)) throw fail("INVALID_TRANSITION");
    if (resolving && !ticket.assigneeUserId) throw invalid("assigneeId", "REQUIRED");
    // 병합된 연결 PR이 있으면 중복 말고는 처분하지 않는다(코드 변경 경로의 해결 조건 유지).
    if (reason !== "duplicate" && (await hasMergedPull(tx, ticket.id))) throw invalid("reason", "NOT_ALLOWED");
    if (resolving && (await resolutionPath(tx, ticket.id)) === "pending") throw fail("TRANSFER_PENDING");
    if (resolving) await assertApproved(tx, ticket.id);
    const primary = reason === "duplicate" ? await primaryOf(tx, ticket.id) : null;
    if (reason === "duplicate" && !primary) throw invalid("reason", "NOT_ALLOWED");
    const rejected = reason === "approval_rejected" ? await rejectedRequest(tx, ticket.id) : null;
    if (reason === "approval_rejected" && !rejected) throw invalid("reason", "NOT_ALLOWED");

    const now = app.now();
    const [disposition] = await tx
      .insert(ticketDispositions)
      .values({
        ticketId: ticket.id,
        reason,
        evidence: input.evidence,
        customerMessage: input.customerMessage ?? null,
        primaryTicketId: primary?.id ?? null,
        approvalRequestId: rejected?.id ?? null,
        decidedBy: actor.userId,
        decidedAt: now,
      })
      .returning();
    const to: TicketStatus = resolving ? "resolved" : "closed";
    const set: Partial<Ticket> = { status: to, ...leaveWaiting(ticket, now) };
    if (resolving) {
      Object.assign(set, { resolvedAt: now, releasedVersion: null });
      if (!ticket.firstResponseAt) set.firstResponseAt = now;
    } else {
      // 종료에는 해결 시각이 있어야 한다(tickets_resolved_ck). 접수·처리 중에서 바로 끝나면 지금으로 둔다.
      Object.assign(set, { closedAt: now, closeReason: "staff_closed", resolvedAt: ticket.resolvedAt ?? now });
    }
    const updated = await save(tx, app, ticket, set);
    await insertMessage(tx, ticket, { authorUserId: actor.userId, visibility: "internal", purpose: "note", body: input.evidence, via: actor.via });
    if (input.customerMessage) {
      await insertMessage(tx, ticket, { authorUserId: actor.userId, visibility: "public", purpose: resolving ? "resolution" : "reply", body: input.customerMessage, via: actor.via });
    }
    await event(tx, ticket, actor, "disposition_recorded", { reason, disposition: disposition.publicId });
    await event(tx, ticket, actor, "status_changed", { from: ticket.status, to, action: "disposition", reason }, true);
    // 무효 접수는 고객에게 알리지 않는다.
    if (input.customerMessage) await noticeRequesters(app, tx, updated, actor, resolving ? "resolved" : "public_reply", input.customerMessage);
    await audit(tx, { actor, requestId }, {
      action: "ticket.disposition_recorded",
      targetType: "ticket",
      targetId: ticket.publicId,
      before: { status: ticket.status },
      after: { status: to, reason },
    });
    return { ticketId: ticket.id, disposition };
  });
  const [me] = await app.db.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
  return { disposition: dispositionView(result.disposition, me?.name ?? ""), ticket: await viewOf(app, actor, result.ticketId) };
}

// ── 고객 해결 확인과 무응답 종료(코드·상태 정의서 18.3, API 명세 22.3) ──

export const feedbackInput = z.strictObject({ expectedVersion: z.number().int().min(1), accepted: z.boolean(), reason: bodyText(20000).optional() });

export const satisfactionInput = z.strictObject({ rating: z.number().int().min(1).max(5), comment: text(1000).optional() });

export async function submitSatisfaction(app: App, actor: Actor, publicId: string, input: z.infer<typeof satisfactionInput>, requestId: string) {
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    if (ticket.requesterUserId !== actor.userId) throw fail("ACTION_NOT_ALLOWED");
    if (ticket.status !== "closed" || ticket.closeReason !== "confirmed") throw fail("INVALID_TRANSITION");
    const [inserted] = await tx.insert(ticketSatisfaction).values({
      ticketId: ticket.id, reopenCount: ticket.reopenCount, submittedBy: actor.userId, ...input,
    }).onConflictDoNothing().returning({ ticketId: ticketSatisfaction.ticketId });
    if (inserted) await audit(tx, { actor, requestId }, { action: "ticket.satisfaction_submitted", targetType: "ticket", targetId: ticket.publicId });
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

/** 수락은 종료(confirm), 미해결은 사유와 함께 처리 중으로(reopen). 요청자 쪽만 쓴다. */
export async function resolutionFeedback(app: App, actor: Actor, publicId: string, input: z.infer<typeof feedbackInput>, requestId: string) {
  if (isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  if (!input.accepted && !input.reason) throw invalid("reason", "REQUIRED");
  if (input.accepted && input.reason) throw invalid("reason", "NOT_ALLOWED");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(publicId).data ?? "00000000-0000-0000-0000-000000000000"));
  if (ticket.status !== "resolved") throw fail("INVALID_TRANSITION");
  return transitionTicket(
    app,
    actor,
    publicId,
    { action: input.accepted ? "confirm" : "reopen", expectedVersion: input.expectedVersion, ...(input.reason ? { message: input.reason } : {}) },
    requestId,
  );
}

export const resolutionPoliciesInput = z.strictObject({
  items: z.array(z.strictObject({ customerId: uuid.nullable(), enabled: z.boolean(), days: z.number().int().min(1).max(90) })).max(500),
});

export async function listResolutionPolicies(app: App, actor: Actor, db: Db = app.db) {
  const rows = await db
    .select({ policy: resolutionPolicies, customer: customers })
    .from(resolutionPolicies)
    .leftJoin(customers, eq(customers.id, resolutionPolicies.customerId))
    .where(eq(resolutionPolicies.organizationId, actor.organizationId))
    .orderBy(sql`${resolutionPolicies.customerId} NULLS FIRST`, customers.name);
  return {
    items: rows.map((r) => ({ customer: r.customer ? { id: r.customer.publicId, name: r.customer.name } : null, enabled: r.policy.enabled, days: r.policy.days })),
  };
}

export async function putResolutionPolicies(app: App, actor: Actor, input: z.infer<typeof resolutionPoliciesInput>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const before = await listResolutionPolicies(app, actor, tx);
    const keys = input.items.map((i) => i.customerId ?? "");
    if (new Set(keys).size !== keys.length) throw invalid("customerId", "DUPLICATE");
    const ids = input.items.map((i) => i.customerId).filter((v): v is string => !!v);
    const found = ids.length
      ? await tx.select().from(customers).where(and(eq(customers.organizationId, actor.organizationId), inArray(customers.publicId, ids)))
      : [];
    if (found.length !== ids.length) throw invalid("customerId", "NOT_ALLOWED");
    await tx.delete(resolutionPolicies).where(eq(resolutionPolicies.organizationId, actor.organizationId));
    if (input.items.length) {
      await tx.insert(resolutionPolicies).values(
        input.items.map((i) => ({
          organizationId: actor.organizationId,
          customerId: i.customerId ? found.find((c) => c.publicId === i.customerId)!.id : null,
          enabled: i.enabled,
          days: i.days,
          updatedBy: actor.userId,
          updatedAt: app.now(),
        })),
      );
    }
    const after = await listResolutionPolicies(app, actor, tx);
    const [org] = await tx.select({ publicId: organizations.publicId }).from(organizations).where(eq(organizations.id, actor.organizationId));
    await audit(tx, { actor, requestId }, { action: "resolution_policies.updated", targetType: "organization", targetId: org.publicId, before, after });
    return after;
  });
}

const SWEEP_BATCH = 200;
/** 한 번 실행에서 도는 묶음 수의 한계. 실패한 건이 남아도 끝나게 한다. */
const SWEEP_ROUNDS = 25;

/**
 * 해결 뒤 무응답 종료. 고객사 정책, 없으면 조직 기본. 정책이 켜져 있고 기간이 지난 티켓만 SQL 에서 고른다.
 * (정책이 없는 티켓이 앞자리를 차지해 다른 티켓이 처리되지 않는 일을 막는다.)
 * 종료 직전 잠금 아래에서 해결 상태와 기간을 다시 본다. 한 건이 실패해도 나머지는 계속한다.
 */
export async function sweepResolved(app: App) {
  const now = app.now();
  const own = alias(resolutionPolicies, "own_policy");
  const base = alias(resolutionPolicies, "base_policy");
  const days = sql<number>`coalesce(${own.days}, ${base.days})`;
  let closed = 0;
  let after = 0;
  for (let round = 0; round < SWEEP_ROUNDS; round++) {
    const rows = await app.db
      .select({ id: tickets.id, days })
      .from(tickets)
      .leftJoin(own, and(eq(own.organizationId, tickets.organizationId), eq(own.customerId, tickets.customerId)))
      .leftJoin(base, and(eq(base.organizationId, tickets.organizationId), isNull(base.customerId)))
      .where(
        and(
          eq(tickets.status, "resolved"),
          gt(tickets.id, after),
          sql`coalesce(${own.enabled}, ${base.enabled}, false)`,
          sql`${tickets.resolvedAt} <= ${now.toISOString()}::timestamptz - make_interval(days => ${days})`,
        ),
      )
      .orderBy(asc(tickets.id))
      .limit(SWEEP_BATCH);
    for (const row of rows) {
      after = row.id;
      try {
        const done = await app.db.transaction(async (tx) => {
          const [locked] = await tx.select().from(tickets).where(and(eq(tickets.id, row.id), eq(tickets.status, "resolved"))).for("update");
          // 거절·재오픈 뒤 다시 해결했다면 새 해결 시각부터 센다.
          if (!locked?.resolvedAt || now.getTime() - locked.resolvedAt.getTime() < row.days * DAY_MS) return false;
          const updated = await save(tx, app, locked, { status: "closed", closeReason: "no_response", closedAt: now });
          await insertMessage(tx, locked, {
            authorUserId: null,
            visibility: "public",
            purpose: "system",
            body: `해결 안내 뒤 ${row.days}일 동안 응답이 없어 요청을 종료했습니다. 해결되지 않았다면 다시 열기를 요청할 수 있습니다.`,
            via: "system",
          });
          await event(tx, locked, null, "status_changed", { from: "resolved", to: "closed", action: "no_response" }, true);
          await audit(tx, { system: true, organizationId: locked.organizationId }, { action: "ticket.closed_no_response", targetType: "ticket", targetId: locked.publicId });
          await noticeRequesters(app, tx, updated, null, "closed_no_response");
          return true;
        });
        if (done) closed++;
      } catch (error) {
        logError(`[worker] 해결 뒤 무응답 종료 실패 (ticketId=${row.id})`, error);
      }
    }
    if (rows.length < SWEEP_BATCH) break;
  }
  return { closed };
}

// ── 참여자 ──────────────────────────────────────────────────────

/** 참여자로 넣을 수 있는 계정의 조건: 그 티켓의 고객사 활성 계정, 고객사 없는 티켓은 직원 요청자 계정. */
function candidateCondition(ticket: Ticket) {
  return and(
    eq(users.organizationId, ticket.organizationId),
    eq(users.status, "active"),
    eq(users.isServiceAccount, false),
    ticket.customerId ? eq(users.customerId, ticket.customerId) : eq(users.role, "member"),
  );
}

async function assertParticipantEditor(tx: Db, actor: Actor, ticket: Ticket) {
  if (isStaff(actor.role)) return;
  if (!(await isRequesterSide(tx, actor, ticket))) throw fail("ACTION_NOT_ALLOWED");
}

export async function participantCandidates(app: App, actor: Actor, publicId: string, query: string | null) {
  const ticket = await findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(publicId).data ?? "00000000-0000-0000-0000-000000000000"));
  await assertParticipantEditor(app.db, actor, ticket);
  const term = (query ?? "").trim();
  if (term.length < 2) throw invalid("query", "TOO_SHORT");
  const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await app.db
    .select({ id: users.publicId, name: users.name, email: users.email })
    .from(users)
    .where(
      and(
        candidateCondition(ticket),
        or(ilike(users.name, like), ilike(users.email, like)),
        notInArray(users.id, sql`(select user_id from ticket_participants where ticket_id = ${ticket.id})`),
      ),
    )
    .limit(20);
  return { items: rows };
}

export async function addParticipant(app: App, actor: Actor, publicId: string, userPublicId: string, requestId: string) {
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    await assertParticipantEditor(tx, actor, ticket);
    if (ticket.status === "closed") throw fail("TICKET_CLOSED");
    const [user] = await tx.select().from(users).where(and(eq(users.publicId, userPublicId), candidateCondition(ticket)));
    if (!user) throw invalid("userId", "NOT_ALLOWED");
    const inserted = await tx
      .insert(ticketParticipants)
      .values({ ticketId: ticket.id, userId: user.id, role: "participant", addedBy: actor.userId })
      .onConflictDoNothing()
      .returning();
    if (inserted.length) {
      await save(tx, app, ticket, {});
      await event(tx, ticket, actor, "participant_added", { userId: user.publicId });
      await audit(tx, { actor, requestId }, { action: "ticket.participant_added", targetType: "ticket", targetId: ticket.publicId, after: { userId: user.publicId } });
      await notify(app, tx, { kind: "participant_added", organizationId: ticket.organizationId, userIds: [user.id], actorUserId: actor.userId, ticket, detail: {} });
    }
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

export async function removeParticipant(app: App, actor: Actor, publicId: string, userPublicId: string, requestId: string) {
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    await assertParticipantEditor(tx, actor, ticket);
    const [row] = await tx
      .select({ p: ticketParticipants, user: users })
      .from(ticketParticipants)
      .innerJoin(users, eq(users.id, ticketParticipants.userId))
      .where(and(eq(ticketParticipants.ticketId, ticket.id), eq(users.publicId, uuid.safeParse(userPublicId).data ?? "00000000-0000-0000-0000-000000000000")));
    if (!row) throw fail("RESOURCE_NOT_FOUND");
    if (row.p.role === "requester") throw fail("ACTION_NOT_ALLOWED");
    if (!isStaff(actor.role) && row.p.addedBy !== actor.userId) throw fail("ACTION_NOT_ALLOWED");
    await tx.delete(ticketParticipants).where(and(eq(ticketParticipants.ticketId, ticket.id), eq(ticketParticipants.userId, row.user.id)));
    await save(tx, app, ticket, {});
    await event(tx, ticket, actor, "participant_removed", { userId: row.user.publicId });
    await audit(tx, { actor, requestId }, { action: "ticket.participant_removed", targetType: "ticket", targetId: ticket.publicId, before: { userId: row.user.publicId } });
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

// ── 답변 초안 ───────────────────────────────────────────────────

const draftView = (d: typeof replyDrafts.$inferSelect) => ({ id: d.publicId, body: d.body, status: d.status, createdAt: iso(d.createdAt) });

export async function createDraft(app: App, actor: Actor, publicId: string, input: z.infer<typeof draftInput>, key: string, requestId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const hash = requestHashOf({ ticket: publicId, draft: input.body });
  return app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    const replay = await replayOf(tx, actor, key, hash);
    if (replay) {
      const [draft] = await tx.select().from(replyDrafts).where(eq(replyDrafts.id, replay.draftId!));
      return { created: false, draft: draftView(draft) };
    }
    if (ticket.status === "closed") throw fail("TICKET_CLOSED");
    const [draft] = await tx
      .insert(replyDrafts)
      .values({ ticketId: ticket.id, body: input.body, createdBy: actor.userId, apiTokenId: actor.token?.id ?? null })
      .returning();
    await tx.insert(requestKeys).values({ userId: actor.userId, idempotencyKey: key, requestHash: hash, draftId: draft.id });
    await save(tx, app, ticket, {});
    await audit(tx, { actor, requestId }, { action: "ticket.draft_created", targetType: "reply_draft", targetId: draft.publicId, after: { ticket: ticket.publicId } });
    await notify(app, tx, { kind: "draft_created", organizationId: ticket.organizationId, userIds: await handlersOf(tx, ticket), actorUserId: actor.userId, ticket, detail: {} });
    return { created: true, draft: draftView(draft) };
  });
}

export async function decideDraft(app: App, actor: Actor, draftPublicId: string, decision: "approve" | "discard", body: string | undefined, requestId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const [found] = await app.db.select().from(replyDrafts).where(eq(replyDrafts.publicId, uuid.safeParse(draftPublicId).data ?? "00000000-0000-0000-0000-000000000000"));
  if (!found) throw fail("RESOURCE_NOT_FOUND");
  const ticketId = await app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.id, found.ticketId), tx, true);
    const [draft] = await tx.select().from(replyDrafts).where(eq(replyDrafts.id, found.id)).for("update");
    if (draft.status !== "pending") throw fail("INVALID_TRANSITION");
    const now = app.now();
    if (decision === "approve") {
      if (ticket.status === "closed") throw fail("TICKET_CLOSED");
      const text = body ?? draft.body;
      const message = await insertMessage(tx, ticket, { authorUserId: actor.userId, visibility: "public", purpose: "reply", body: text, via: actor.via });
      await tx.update(replyDrafts).set({ status: "approved", decidedBy: actor.userId, decidedAt: now, messageId: message.id }).where(eq(replyDrafts.id, draft.id));
      const updated = await save(tx, app, ticket, ticket.firstResponseAt ? {} : { firstResponseAt: now });
      await event(tx, ticket, actor, "draft_approved", { draftId: draft.publicId, edited: text !== draft.body });
      await noticeRequesters(app, tx, updated, actor, "public_reply", text);
    } else {
      await tx.update(replyDrafts).set({ status: "discarded", decidedBy: actor.userId, decidedAt: now }).where(eq(replyDrafts.id, draft.id));
      await save(tx, app, ticket, {});
      await event(tx, ticket, actor, "draft_discarded", { draftId: draft.publicId });
    }
    await audit(tx, { actor, requestId }, { action: `ticket.draft_${decision === "approve" ? "approved" : "discarded"}`, targetType: "reply_draft", targetId: draft.publicId });
    return ticket.id;
  });
  return viewOf(app, actor, ticketId);
}

// ── 투입시간 ────────────────────────────────────────────────────

/** 조직 시간대의 오늘(YYYY-MM-DD). */
export const localDate = (date: Date, timezone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(date);

function checkWorkDate(value: string, today: string) {
  const day = Date.parse(`${value}T00:00:00Z`);
  const base = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(day) || localDateIsInvalid(value)) throw invalid("workDate", "INVALID_FORMAT");
  if (day > base || base - day > 90 * DAY_MS) throw invalid("workDate", "NOT_ALLOWED");
}
const localDateIsInvalid = (value: string) => new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value;

async function recomputeTime(tx: Tx, app: App, ticket: Ticket) {
  const [sum] = await tx
    .select({ total: sql<number>`coalesce(sum(${timeEntries.minutes}), 0)::int` })
    .from(timeEntries)
    .where(and(eq(timeEntries.ticketId, ticket.id), isNull(timeEntries.voidedAt)));
  return save(tx, app, ticket, { timeSpentMinutes: sum.total });
}

const entryView = (e: typeof timeEntries.$inferSelect, user: { publicId: string; name: string }) => ({
  id: e.publicId,
  workDate: e.workDate,
  minutes: e.minutes,
  phase: e.phase,
  note: e.note,
  user: { id: user.publicId, name: user.name },
  voidedAt: iso(e.voidedAt),
  createdAt: iso(e.createdAt),
});

export async function logTime(app: App, actor: Actor, publicId: string, input: z.infer<typeof timeEntryInput>, requestId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  return app.db.transaction(async (tx) => {
    const ticket = await lockTicket(app, tx, actor, publicId);
    if (ticket.status === "closed") throw fail("TICKET_CLOSED");
    const org = await orgOf(tx, ticket.organizationId);
    checkWorkDate(input.workDate, localDate(app.now(), org.timezone));
    const [entry] = await tx.insert(timeEntries).values({ ticketId: ticket.id, userId: actor.userId, ...input }).returning();
    await recomputeTime(tx, app, ticket);
    await event(tx, ticket, actor, "time_logged", { entryId: entry.publicId, minutes: entry.minutes });
    await audit(tx, { actor, requestId }, { action: "time_entry.created", targetType: "time_entry", targetId: entry.publicId, after: input });
    return entryView(entry, { publicId: actor.userPublicId, name: actor.name });
  });
}

export async function changeTimeEntry(
  app: App,
  actor: Actor,
  entryPublicId: string,
  change: { patch: z.infer<typeof timeEntryPatch> } | { void: true },
  requestId: string,
) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const [found] = await app.db.select().from(timeEntries).where(eq(timeEntries.publicId, uuid.safeParse(entryPublicId).data ?? "00000000-0000-0000-0000-000000000000"));
  if (!found) throw fail("RESOURCE_NOT_FOUND");
  return app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.id, found.ticketId), tx, true);
    const [entry] = await tx.select().from(timeEntries).where(eq(timeEntries.id, found.id)).for("update");
    if (entry.userId !== actor.userId && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
    if (entry.voidedAt) throw fail("INVALID_TRANSITION");
    const now = app.now();
    let updated: typeof timeEntries.$inferSelect;
    if ("void" in change) {
      [updated] = await tx.update(timeEntries).set({ voidedAt: now, voidedBy: actor.userId, updatedAt: now }).where(eq(timeEntries.id, entry.id)).returning();
    } else {
      if (change.patch.workDate) {
        const org = await orgOf(tx, ticket.organizationId);
        checkWorkDate(change.patch.workDate, localDate(now, org.timezone));
      }
      [updated] = await tx.update(timeEntries).set({ ...change.patch, updatedAt: now }).where(eq(timeEntries.id, entry.id)).returning();
    }
    await recomputeTime(tx, app, ticket);
    await event(tx, ticket, actor, "time_logged", { entryId: entry.publicId, minutes: updated.minutes, voided: !!updated.voidedAt });
    await audit(tx, { actor, requestId }, {
      action: "void" in change ? "time_entry.voided" : "time_entry.updated",
      targetType: "time_entry",
      targetId: entry.publicId,
      before: { workDate: entry.workDate, minutes: entry.minutes, note: entry.note, phase: entry.phase },
      after: "void" in change ? { voided: true } : change.patch,
    });
    const [user] = await tx.select().from(users).where(eq(users.id, entry.userId));
    return entryView(updated, user);
  });
}

// ── 무응답 처리(워커) ───────────────────────────────────────────

/**
 * 답변 대기가 오래된 티켓을 다시 알리고, 더 오래되면 요청자 무응답으로 종료한다(FSD §8 답변 대기와 종료 뒤).
 * 고객사에 무응답 종료일이 있으면 그 값을 쓴다. 알릴 때가 됐거나 종료할 때가 된 티켓만 고르고, 남은 것이 없을 때까지 묶음으로 돈다.
 * 한 건이 실패해도 나머지는 계속한다.
 */
export async function sweepWaiting(app: App) {
  const now = app.now();
  const at = sql`${now.toISOString()}::timestamptz`;
  const closeDays = sql<number>`coalesce(${customers.waitingCloseDays}, ${organizations.waitingCloseDays})`;
  let reminded = 0;
  let closed = 0;
  let after = 0;
  for (let round = 0; round < SWEEP_ROUNDS; round++) {
    const rows = await app.db
      .select({ ticket: tickets, org: organizations, customerDays: customers.waitingCloseDays })
      .from(tickets)
      .innerJoin(organizations, eq(organizations.id, tickets.organizationId))
      .leftJoin(customers, eq(customers.id, tickets.customerId))
      .where(
        and(
          eq(tickets.status, "waiting_for_requester"),
          gt(tickets.id, after),
          or(
            sql`${tickets.waitingSince} <= ${at} - make_interval(days => ${closeDays})`,
            and(isNull(tickets.reminderSentAt), sql`${tickets.waitingSince} <= ${at} - make_interval(days => ${organizations.waitingReminderDays})`),
          ),
        ),
      )
      .orderBy(asc(tickets.id))
      .limit(SWEEP_BATCH);
    for (const { ticket, org, customerDays } of rows) {
      after = ticket.id;
      const waited = now.getTime() - ticket.waitingSince!.getTime();
      const days = customerDays ?? org.waitingCloseDays;
      try {
        if (waited >= days * DAY_MS) {
          const done = await app.db.transaction(async (tx) => {
            const [locked] = await tx.select().from(tickets).where(and(eq(tickets.id, ticket.id), eq(tickets.status, "waiting_for_requester"))).for("update");
            if (!locked) return false;
            const updated = await save(tx, app, locked, { status: "closed", closeReason: "no_response", closedAt: now, ...leaveWaiting(locked, now) });
            await insertMessage(tx, locked, {
              authorUserId: null,
              visibility: "public",
              purpose: "system",
              body: `답변이 ${days}일 동안 없어 요청을 종료했습니다. 종료 뒤 ${org.reopenRequestDays}일 안에 답하면 다시 열기를 요청할 수 있습니다.`,
              via: "system",
            });
            await event(tx, locked, null, "status_changed", { from: "waiting_for_requester", to: "closed", action: "no_response" }, true);
            await audit(tx, { system: true, organizationId: locked.organizationId }, { action: "ticket.closed_no_response", targetType: "ticket", targetId: locked.publicId });
            await noticeRequesters(app, tx, updated, null, "closed_no_response");
            return true;
          });
          if (done) closed++;
        } else if (waited >= org.waitingReminderDays * DAY_MS && !ticket.reminderSentAt) {
          const done = await app.db.transaction(async (tx) => {
            const [locked] = await tx.select().from(tickets).where(and(eq(tickets.id, ticket.id), eq(tickets.status, "waiting_for_requester"), isNull(tickets.reminderSentAt))).for("update");
            if (!locked) return false;
            await tx.update(tickets).set({ reminderSentAt: now }).where(eq(tickets.id, locked.id));
            await event(tx, locked, null, "reminder_sent");
            await noticeRequesters(app, tx, locked, null, "waiting_reminder");
            return true;
          });
          if (done) reminded++;
        }
      } catch (error) {
        logError(`[worker] 답변 대기 정리 실패 (ticketId=${ticket.id})`, error);
      }
    }
    if (rows.length < SWEEP_BATCH) break;
  }
  return { reminded, closed };
}


