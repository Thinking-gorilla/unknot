import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { approvalPolicies, approvalRequests, organizations, serviceSubtypes, ticketEvents, tickets, users } from "../db/schema";
import { ApiError, fail, invalid, type FieldError } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { addBusinessMinutes, DEFAULT_HOURS } from "./business-time";
import { notify } from "./notify";
import { iso } from "./paging";
import { findVisible, ticketNumber } from "./ticket-core";

/** 서비스 요청 사전 승인(코드·상태 정의서 18.5, API 명세 22.5). */

type Ticket = typeof tickets.$inferSelect;
type Request = typeof approvalRequests.$inferSelect;

const DUE_BUSINESS_MINUTES = 3 * 9 * 60; // 3영업일(기본 시간표 하루 9시간)
const APPROVER_ROLES = ["admin", "agent", "customer_admin"] as const;

async function activePolicy(db: Db, ticket: Pick<Ticket, "type" | "subtypeId">) {
  if (ticket.type !== "service_request" || !ticket.subtypeId) return null;
  const [policy] = await db
    .select()
    .from(approvalPolicies)
    .where(and(eq(approvalPolicies.subtypeId, ticket.subtypeId), eq(approvalPolicies.isActive, true)));
  return policy ?? null;
}

async function latestRequest(db: Db, ticketId: number) {
  const [row] = await db.select().from(approvalRequests).where(eq(approvalRequests.ticketId, ticketId)).orderBy(desc(approvalRequests.requestedAt), desc(approvalRequests.id)).limit(1);
  return row ?? null;
}

async function dueFrom(db: Db, organizationId: number, from: Date) {
  const [org] = await db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, organizationId));
  return addBusinessMinutes({ timezone: org.timezone, hours: DEFAULT_HOURS, holidays: new Set() }, from, DUE_BUSINESS_MINUTES);
}

async function openRequest(app: App, tx: Db, ticket: Ticket, approverUserId: number, requestedBy: number | null, summary: string | null) {
  const now = app.now();
  const [request] = await tx
    .insert(approvalRequests)
    .values({ ticketId: ticket.id, approverUserId, summary, requestedBy, requestedAt: now, dueAt: await dueFrom(tx, ticket.organizationId, now) })
    .returning();
  await tx.insert(ticketEvents).values({ ticketId: ticket.id, kind: "approval_requested", isPublic: false, actorUserId: requestedBy, detail: { requestId: request.publicId } });
  await notify(app, tx, { kind: "approval_requested", organizationId: ticket.organizationId, userIds: [approverUserId], actorUserId: requestedBy, ticket, detail: {} });
  return request;
}

/**
 * 접수·재분류 뒤 부른다. 승인 정책이 걸린 세부 유형이면 대기 요청을 만든다.
 * 이미 대기·승인된 요청이 있으면 그대로 둔다.
 */
export async function ensureApproval(app: App, tx: Db, ticket: Ticket) {
  const policy = await activePolicy(tx, ticket);
  if (!policy) return;
  const latest = await latestRequest(tx, ticket.id);
  // 대기·승인이면 그대로, 거절이면 담당자가 보완해 다시 요청한다.
  if (latest) return;
  await openRequest(app, tx, ticket, policy.approverUserId, null, null);
}

/** 처리 시작·이관·해결형 처분 앞에서 부른다. 대기·거절이면 막는다. */
export async function assertApproved(db: Db, ticketId: number) {
  const latest = await latestRequest(db, ticketId);
  if (latest && latest.status !== "approved") throw fail("APPROVAL_REQUIRED");
}

/** 처분 `approval_rejected`의 근거. 최근 요청이 거절이면 그 요청. */
export async function rejectedRequest(db: Db, ticketId: number) {
  const latest = await latestRequest(db, ticketId);
  return latest?.status === "rejected" ? latest : null;
}

async function canDecide(db: Db, actor: Actor, request: Request, now: Date) {
  if (request.status !== "pending") return false;
  if (request.approverUserId === actor.userId) return true;
  if (actor.role !== "admin") return false;
  const [approver] = await db.select({ status: users.status }).from(users).where(eq(users.id, request.approverUserId));
  return approver?.status !== "active" || request.dueAt <= now;
}

const nameOf = async (db: Db, id: number | null) => (id ? ((await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? "") : null);

async function stateOf(app: App, actor: Actor, ticket: Ticket) {
  const rows = await app.db.select().from(approvalRequests).where(eq(approvalRequests.ticketId, ticket.id)).orderBy(desc(approvalRequests.requestedAt), desc(approvalRequests.id));
  const [subtype] = ticket.subtypeId ? await app.db.select().from(serviceSubtypes).where(eq(serviceSubtypes.id, ticket.subtypeId)) : [];
  const policy = await activePolicy(app.db, ticket);
  const latest = rows[0];
  const now = app.now();
  return {
    required: !!policy || !!latest,
    state: latest?.status ?? ("none" as const),
    ticket: { id: ticket.publicId, number: ticketNumber(ticket.number), title: ticket.title, subtype: subtype ? { code: subtype.code, name: subtype.name } : null },
    requests: await Promise.all(
      rows.map(async (r) => ({
        id: r.publicId,
        status: r.status,
        summary: r.summary,
        approver: { name: (await nameOf(app.db, r.approverUserId)) ?? "" },
        requestedBy: r.requestedBy ? { name: (await nameOf(app.db, r.requestedBy)) ?? "" } : null,
        requestedAt: iso(r.requestedAt),
        dueAt: iso(r.dueAt),
        decidedBy: r.decidedBy ? { name: (await nameOf(app.db, r.decidedBy)) ?? "" } : null,
        decidedAt: iso(r.decidedAt),
        reason: r.decisionReason,
      })),
    ),
    canDecide: latest ? await canDecide(app.db, actor, latest, now) : false,
    canRequest: isStaff(actor.role) && !!policy && latest?.status === "rejected" && ticket.status === "new",
  };
}

/** 직원과 그 티켓의 승인자만 본다. */
async function visibleTicket(app: App, actor: Actor, ticketPublicId: string, db: Db = app.db, lock = false) {
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId), db, lock);
  if (!(await canAccessApproval(db, actor, ticket.id))) throw fail("ACTION_NOT_ALLOWED");
  return ticket;
}

/** 티켓 열람 범위를 확인한 뒤 승인 상태를 볼 수 있는지 확인한다. */
export async function canAccessApproval(db: Db, actor: Actor, ticketId: number) {
  if (isStaff(actor.role)) return true;
  const [mine] = await db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(and(eq(approvalRequests.ticketId, ticketId), eq(approvalRequests.approverUserId, actor.userId)))
    .limit(1);
  return !!mine;
}

export async function getApproval(app: App, actor: Actor, ticketPublicId: string) {
  return stateOf(app, actor, await visibleTicket(app, actor, ticketPublicId));
}

export const decisionInput = z.strictObject({ requestId: uuid, decision: z.enum(["approve", "reject"]), reason: text(2000).optional() });
export const approvalRequestInput = z.strictObject({ summary: bodyText(5000) });

export async function decideApproval(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof decisionInput>, requestId: string) {
  if (input.decision === "reject" && !input.reason) throw invalid("reason", "REQUIRED");
  const ticket = await app.db.transaction(async (tx) => {
    const ticket = await visibleTicket(app, actor, ticketPublicId, tx, true);
    const [request] = await tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.publicId, input.requestId), eq(approvalRequests.ticketId, ticket.id)))
      .for("update");
    if (!request) throw fail("RESOURCE_NOT_FOUND");
    if (request.status !== "pending") throw fail("INVALID_TRANSITION");
    if (!(await canDecide(tx, actor, request, app.now()))) throw fail("ACTION_NOT_ALLOWED");
    const status = input.decision === "approve" ? "approved" : "rejected";
    await tx
      .update(approvalRequests)
      .set({ status, decidedBy: actor.userId, decidedAt: app.now(), decisionReason: input.reason ?? null })
      .where(eq(approvalRequests.id, request.id));
    await tx.insert(ticketEvents).values({
      ticketId: ticket.id,
      kind: "approval_decided",
      isPublic: false,
      actorUserId: actor.userId,
      detail: { requestId: request.publicId, decision: status, reason: input.reason ?? null },
    });
    const handlers = [ticket.assigneeUserId, request.requestedBy].filter((v): v is number => v !== null);
    await notify(app, tx, { kind: "approval_decided", organizationId: ticket.organizationId, userIds: handlers, actorUserId: actor.userId, ticket, detail: { decision: status } });
    await audit(tx, { actor, requestId }, {
      action: `ticket.approval_${status}`,
      targetType: "ticket",
      targetId: ticket.publicId,
      after: { requestId: request.publicId, decision: status, reason: input.reason ?? null },
    });
    return ticket;
  });
  return stateOf(app, actor, ticket);
}

export async function requestApproval(app: App, actor: Actor, ticketPublicId: string, summary: string, requestId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const ticket = await app.db.transaction(async (tx) => {
    const ticket = await visibleTicket(app, actor, ticketPublicId, tx, true);
    const policy = await activePolicy(tx, ticket);
    const latest = await latestRequest(tx, ticket.id);
    if (!policy || (latest && latest.status !== "rejected")) throw invalid("approval", "NOT_ALLOWED");
    if (ticket.status !== "new") throw fail("INVALID_TRANSITION");
    const request = await openRequest(app, tx, ticket, policy.approverUserId, actor.userId, summary);
    await audit(tx, { actor, requestId }, { action: "ticket.approval_requested", targetType: "ticket", targetId: ticket.publicId, after: { requestId: request.publicId } });
    return ticket;
  });
  return stateOf(app, actor, ticket);
}

// ── 관리자: 승인 정책 ───────────────────────────────────────────

export const approvalPoliciesInput = z.strictObject({
  items: z.array(z.strictObject({ subtype: text(30), approverId: uuid, isActive: z.boolean() })).max(50),
});

export async function listApprovalPolicies(app: App, actor: Actor, db: Db = app.db) {
  const rows = await db
    .select({ policy: approvalPolicies, subtype: serviceSubtypes, approver: users })
    .from(approvalPolicies)
    .innerJoin(serviceSubtypes, eq(serviceSubtypes.id, approvalPolicies.subtypeId))
    .innerJoin(users, eq(users.id, approvalPolicies.approverUserId))
    .where(eq(approvalPolicies.organizationId, actor.organizationId))
    .orderBy(serviceSubtypes.sortOrder, serviceSubtypes.id);
  return {
    items: rows.map((r) => ({ subtype: { code: r.subtype.code, name: r.subtype.name }, approver: { id: r.approver.publicId, name: r.approver.name }, isActive: r.policy.isActive })),
  };
}

export async function putApprovalPolicies(app: App, actor: Actor, input: z.infer<typeof approvalPoliciesInput>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const before = await listApprovalPolicies(app, actor, tx);
    const fields: FieldError[] = [];
    if (new Set(input.items.map((i) => i.subtype)).size !== input.items.length) fields.push({ field: "subtype", code: "DUPLICATE" });
    const rows: (typeof approvalPolicies.$inferInsert)[] = [];
    for (const item of input.items) {
      const [subtype] = await tx
        .select({ id: serviceSubtypes.id })
        .from(serviceSubtypes)
        .where(and(eq(serviceSubtypes.organizationId, actor.organizationId), eq(serviceSubtypes.code, item.subtype)));
      const [approver] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.publicId, item.approverId), eq(users.organizationId, actor.organizationId), eq(users.status, "active"), inArray(users.role, [...APPROVER_ROLES])));
      if (!subtype) fields.push({ field: "subtype", code: "NOT_ALLOWED" });
      if (!approver) fields.push({ field: "approverId", code: "NOT_ALLOWED" });
      if (subtype && approver) rows.push({ subtypeId: subtype.id, organizationId: actor.organizationId, approverUserId: approver.id, isActive: item.isActive, updatedAt: app.now() });
    }
    if (fields.length) throw new ApiError("VALIDATION_FAILED", { fields: [...new Map(fields.map((f) => [f.field, f])).values()] });
    await tx.delete(approvalPolicies).where(eq(approvalPolicies.organizationId, actor.organizationId));
    if (rows.length) await tx.insert(approvalPolicies).values(rows);
    const after = await listApprovalPolicies(app, actor, tx);
    const [org] = await tx.select({ publicId: organizations.publicId }).from(organizations).where(eq(organizations.id, actor.organizationId));
    await audit(tx, { actor, requestId }, { action: "approval_policies.updated", targetType: "organization", targetId: org.publicId, before, after });
    return after;
  });
}
