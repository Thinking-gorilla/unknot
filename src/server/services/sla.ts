import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import {
  businessCalendars,
  calendarHolidays,
  customers,
  olaPolicies,
  slaPolicies,
  teams,
  ticketDeadlines,
  ticketEvents,
  tickets,
  users,
  type BusinessHours,
  type SlaTargets,
} from "../db/schema";
import { fail, invalid, logError } from "../http/errors";
import { text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { addBusinessMinutesCapped, businessMinutesBetween, fitsCalendar, validHours, validTimezone, type Calendar } from "./business-time";
import { handlersOf, notify, teamMemberIds } from "./notify";
import { iso } from "./paging";
import { deadlineState } from "./sla-state";

/** 영업시간 SLA·에스컬레이션(코드·상태 정의서 14장, API 명세 18장). */

type Ticket = typeof tickets.$inferSelect;
type Policy = typeof slaPolicies.$inferSelect;
type Deadline = typeof ticketDeadlines.$inferSelect;
const KINDS = ["response", "resolution"] as const;
const DONE = new Set(["resolved", "closed"]);
const NO_ID = "00000000-0000-0000-0000-000000000000";

export async function loadCalendar(db: Db, calendarId: number): Promise<Calendar> {
  const [row] = await db.select().from(businessCalendars).where(eq(businessCalendars.id, calendarId));
  const holidays = await db.select({ date: calendarHolidays.holidayDate }).from(calendarHolidays).where(eq(calendarHolidays.calendarId, calendarId));
  return { timezone: row.timezone, hours: row.hours, holidays: new Set(holidays.map((h) => h.date)) };
}

/** 티켓 고객사의 활성 정책, 없으면 조직 기본 정책. */
async function policyFor(db: Db, ticket: Pick<Ticket, "organizationId" | "customerId">) {
  const rows = await db
    .select()
    .from(slaPolicies)
    .where(
      and(
        eq(slaPolicies.organizationId, ticket.organizationId),
        eq(slaPolicies.isActive, true),
        ticket.customerId ? or(eq(slaPolicies.customerId, ticket.customerId), isNull(slaPolicies.customerId)) : isNull(slaPolicies.customerId),
      ),
    );
  return rows.find((p) => p.customerId !== null) ?? rows[0] ?? null;
}

function schedule(cal: Calendar, d: Pick<Deadline, "startedAt" | "targetMinutes" | "pausedMinutes">, warnPercent: number) {
  return {
    warnAt: addBusinessMinutesCapped(cal, d.startedAt, Math.floor((d.targetMinutes * warnPercent) / 100) + d.pausedMinutes),
    dueAt: addBusinessMinutesCapped(cal, d.startedAt, d.targetMinutes + d.pausedMinutes),
  };
}

/** 접수 때 기한을 붙인다. 모든 접수 경로가 routeNewTicket 에서 부른다. */
export async function attachDeadlines(app: App, tx: Db, ticket: Ticket) {
  const policy = await policyFor(tx, ticket);
  if (!policy) return;
  const cal = await loadCalendar(tx, policy.calendarId);
  const startedAt = app.now();
  for (const kind of KINDS) {
    const targetMinutes = policy.targets[ticket.priority][kind];
    await tx.insert(ticketDeadlines).values({
      ticketId: ticket.id,
      kind,
      policyId: policy.id,
      policyVersion: policy.version,
      targetMinutes,
      startedAt,
      ...schedule(cal, { startedAt, targetMinutes, pausedMinutes: 0 }, policy.warnPercent),
    });
  }
}

/**
 * 티켓이 바뀐 뒤 기한을 맞춘다(코드·상태 정의서 14.2). ticket-ops 의 save 가 모든 변경에서 부른다.
 * 첫 응답·해결은 충족, 답변 대기는 일시정지, 재오픈은 충족 해제, 우선순위 변경은 목표 재계산.
 */
export async function syncDeadlines(app: App, tx: Db, before: Ticket, after: Ticket) {
  const rows = await tx.select().from(ticketDeadlines).where(eq(ticketDeadlines.ticketId, after.id)).for("update");
  if (!rows.length) return;
  const now = app.now();
  const [policy] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, rows[0].policyId));
  const cal = await loadCalendar(tx, policy.calendarId);
  const wasDone = DONE.has(before.status);
  const isDone = DONE.has(after.status);
  const wasWaiting = before.status === "waiting_for_requester";
  const isWaiting = after.status === "waiting_for_requester";

  for (const d of rows) {
    const next = { ...d };
    // 멈춤 해제: 대기에서 나오거나 해결·종료되면 멈춘 업무시간을 더한다.
    if (next.pausedAt && (!isWaiting || isDone)) {
      next.pausedMinutes += businessMinutesBetween(cal, next.pausedAt, now);
      next.pausedAt = null;
    }
    if (d.kind === "response" && !next.metAt && after.firstResponseAt) next.metAt = after.firstResponseAt;
    if (d.kind === "resolution") {
      if (!wasDone && isDone && !next.metAt) next.metAt = now;
      if (wasDone && !isDone && next.metAt) {
        // 다시 열림: 해결부터 지금까지는 멈춘 시간으로 본다.
        next.pausedMinutes += businessMinutesBetween(cal, next.metAt, now);
        next.metAt = null;
      }
    }
    if (!next.metAt && policy.pauseOnWaiting && isWaiting && !wasWaiting && !next.pausedAt) next.pausedAt = now;
    if (!next.metAt && after.priority !== before.priority) {
      next.targetMinutes = policy.targets[after.priority][d.kind];
      next.policyVersion = policy.version;
    }
    if (next.targetMinutes !== d.targetMinutes || next.pausedMinutes !== d.pausedMinutes) Object.assign(next, schedule(cal, next, policy.warnPercent));
    if (next.warnAt > now) next.warnedAt = null;
    if (next.dueAt > now) next.breachedAt = null;
    const changed = (["metAt", "pausedAt", "pausedMinutes", "targetMinutes", "warnAt", "dueAt", "warnedAt", "breachedAt"] as const).some(
      (k) => String(next[k]) !== String(d[k]),
    );
    if (changed) {
      await tx
        .update(ticketDeadlines)
        .set({
          metAt: next.metAt,
          pausedAt: next.pausedAt,
          pausedMinutes: next.pausedMinutes,
          targetMinutes: next.targetMinutes,
          policyVersion: next.policyVersion,
          warnAt: next.warnAt,
          dueAt: next.dueAt,
          warnedAt: next.warnedAt,
          breachedAt: next.breachedAt,
          updatedAt: now,
        })
        .where(eq(ticketDeadlines.id, d.id));
    }
  }
}

// ── 에스컬레이션 ───────────────────────────────────────────────

/** 워커가 5분마다 부른다(코드·상태 정의서 14.4). 기한마다 경고·초과를 한 번씩 알린다. */
export async function sweepSla(app: App) {
  const now = app.now();
  const due = await app.db
    .select({ id: ticketDeadlines.id })
    .from(ticketDeadlines)
    .innerJoin(tickets, eq(tickets.id, ticketDeadlines.ticketId))
    .where(
      and(
        sql`${tickets.status} not in ('resolved', 'closed')`,
        isNull(ticketDeadlines.metAt),
        isNull(ticketDeadlines.pausedAt),
        or(and(lte(ticketDeadlines.warnAt, now), isNull(ticketDeadlines.warnedAt)), and(lte(ticketDeadlines.dueAt, now), isNull(ticketDeadlines.breachedAt))),
      ),
    )
    .orderBy(asc(ticketDeadlines.dueAt))
    .limit(200);
  let sent = 0;
  for (const { id } of due) {
    // 한 건이 실패해도 나머지 기한의 경고·초과 알림은 계속 보낸다.
    await app.db.transaction(async (tx) => {
      const [d] = await tx.select().from(ticketDeadlines).where(eq(ticketDeadlines.id, id)).for("update");
      const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, d.ticketId));
      if (d.metAt || d.pausedAt || DONE.has(ticket.status)) return;
      const breached = now >= d.dueAt && !d.breachedAt;
      if (!breached && (now < d.warnAt || d.warnedAt)) return;
      const kind = breached ? "sla_breached" : "sla_warning";
      await tx
        .update(ticketDeadlines)
        .set(breached ? { breachedAt: now, warnedAt: d.warnedAt ?? now, updatedAt: now } : { warnedAt: now, updatedAt: now })
        .where(eq(ticketDeadlines.id, d.id));
      const [policy] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, d.policyId));
      const ids = [
        ...(await handlersOf(tx, ticket, true)),
        ...(await teamMemberIds(tx, policy.escalationTeamId)),
        ...(policy.escalationUserId ? [policy.escalationUserId] : []),
      ];
      const detail = { deadline: d.kind, dueAt: d.dueAt.toISOString() };
      await tx.insert(ticketEvents).values({ ticketId: ticket.id, kind, isPublic: false, detail });
      await notify(app, tx, { kind, organizationId: ticket.organizationId, userIds: [...new Set(ids)], ticket, detail });
      sent++;
    }).catch((error: unknown) => logError(`[worker] SLA 알림 실패 (deadlineId=${id})`, error));
  }
  return { sent };
}

// ── 티켓 기한 조회 ─────────────────────────────────────────────

export async function ticketSla(app: App, actor: Actor, ticket: Ticket) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const rows = await app.db.select().from(ticketDeadlines).where(eq(ticketDeadlines.ticketId, ticket.id)).orderBy(asc(ticketDeadlines.id));
  if (!rows.length) {
    const policy = await policyFor(app.db, ticket);
    const timezone = policy ? (await loadCalendar(app.db, policy.calendarId)).timezone : null;
    return { policy: null, timezone, deadlines: [] };
  }
  const [policy] = await app.db.select().from(slaPolicies).where(eq(slaPolicies.id, rows[0].policyId));
  const cal = await loadCalendar(app.db, policy.calendarId);
  const now = app.now();
  return {
    policy: { id: policy.publicId, name: policy.name, version: rows[0].policyVersion },
    timezone: cal.timezone,
    deadlines: rows.map((d) => {
      const state = deadlineState(d, now);
      return {
        kind: d.kind,
        targetMinutes: d.targetMinutes,
        dueAt: iso(d.dueAt),
        warnAt: iso(d.warnAt),
        metAt: iso(d.metAt),
        pausedAt: iso(d.pausedAt),
        state,
        remainingMinutes: state === "met" ? null : businessMinutesBetween(cal, d.pausedAt ?? now, d.dueAt),
        pausedMinutes: d.pausedMinutes + (d.pausedAt ? businessMinutesBetween(cal, d.pausedAt, now) : 0),
      };
    }),
  };
}

// ── 관리자: 캘린더 ─────────────────────────────────────────────

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/);
const hoursInput = z.array(z.array(z.strictObject({ start: hm, end: hm })).max(4)).length(7);
const holidayInput = z.array(z.strictObject({ date: z.iso.date(), name: text(100) })).max(400);
export const calendarInput = z.strictObject({ name: text(100), timezone: z.string().trim().min(1).max(50).default("Asia/Seoul"), hours: hoursInput, holidays: holidayInput.default([]) });
export const calendarPatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(100).optional(),
  timezone: z.string().trim().min(1).max(50).optional(),
  hours: hoursInput.optional(),
  holidays: holidayInput.optional(),
});

function checkCalendar(input: { timezone?: string; hours?: BusinessHours; holidays?: { date: string }[] }) {
  if (input.timezone !== undefined && !validTimezone(input.timezone)) throw invalid("timezone", "NOT_ALLOWED");
  if (input.hours !== undefined && !validHours(input.hours)) throw invalid("hours", "NOT_ALLOWED");
  if (input.holidays && new Set(input.holidays.map((h) => h.date)).size !== input.holidays.length) throw invalid("holidays", "DUPLICATE");
}

async function calendarView(db: Db, row: typeof businessCalendars.$inferSelect) {
  const holidays = await db.select().from(calendarHolidays).where(eq(calendarHolidays.calendarId, row.id)).orderBy(asc(calendarHolidays.holidayDate));
  return { id: row.publicId, name: row.name, timezone: row.timezone, hours: row.hours, holidays: holidays.map((h) => ({ date: h.holidayDate, name: h.name })), version: row.version };
}

async function ownCalendar(db: Db, actor: Actor, publicId: string, lock = false) {
  const q = db.select().from(businessCalendars).where(and(eq(businessCalendars.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(businessCalendars.organizationId, actor.organizationId)));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

async function nameTaken(db: Db, organizationId: number, name: string, exceptId = 0) {
  const [row] = await db.select({ id: businessCalendars.id }).from(businessCalendars).where(and(eq(businessCalendars.organizationId, organizationId), eq(businessCalendars.name, name)));
  return !!row && row.id !== exceptId;
}

export async function listCalendars(app: App, actor: Actor) {
  const rows = await app.db.select().from(businessCalendars).where(eq(businessCalendars.organizationId, actor.organizationId)).orderBy(asc(businessCalendars.name));
  return Promise.all(rows.map((r) => calendarView(app.db, r)));
}

export async function createCalendar(app: App, actor: Actor, input: z.infer<typeof calendarInput>, requestId: string) {
  checkCalendar(input);
  return app.db.transaction(async (tx) => {
    if (await nameTaken(tx, actor.organizationId, input.name)) throw invalid("name", "DUPLICATE");
    const [row] = await tx.insert(businessCalendars).values({ organizationId: actor.organizationId, name: input.name, timezone: input.timezone, hours: input.hours }).returning();
    if (input.holidays.length) await tx.insert(calendarHolidays).values(input.holidays.map((h) => ({ calendarId: row.id, holidayDate: h.date, name: h.name })));
    await audit(tx, { actor, requestId }, { action: "business_calendar.created", targetType: "business_calendar", targetId: row.publicId, after: { name: row.name, timezone: row.timezone } });
    return calendarView(tx, row);
  });
}

export async function updateCalendar(app: App, actor: Actor, publicId: string, input: z.infer<typeof calendarPatch>, requestId: string) {
  checkCalendar(input);
  return app.db.transaction(async (tx) => {
    const row = await ownCalendar(tx, actor, publicId, true);
    if (row.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (input.name !== undefined && (await nameTaken(tx, actor.organizationId, input.name, row.id))) throw invalid("name", "DUPLICATE");
    const [updated] = await tx
      .update(businessCalendars)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        ...(input.hours !== undefined ? { hours: input.hours } : {}),
        version: row.version + 1,
        updatedAt: app.now(),
      })
      .where(eq(businessCalendars.id, row.id))
      .returning();
    if (input.holidays) {
      await tx.delete(calendarHolidays).where(eq(calendarHolidays.calendarId, row.id));
      if (input.holidays.length) await tx.insert(calendarHolidays).values(input.holidays.map((h) => ({ calendarId: row.id, holidayDate: h.date, name: h.name })));
    }
    // 영업 구간이나 휴일을 줄여서, 이 캘린더를 쓰는 활성 정책의 목표가 닿지 않게 되면 막는다(코드·상태 정의서 14.1).
    if (input.hours !== undefined || input.holidays !== undefined || input.timezone !== undefined) {
      const cal = await loadCalendar(tx, row.id);
      const policies = await tx.select({ targets: slaPolicies.targets }).from(slaPolicies).where(and(eq(slaPolicies.calendarId, row.id), eq(slaPolicies.isActive, true)));
      const olas = await tx.select({ minutes: olaPolicies.targetMinutes }).from(olaPolicies).where(and(eq(olaPolicies.calendarId, row.id), eq(olaPolicies.isActive, true)));
      const longest = Math.max(0, ...policies.map((p) => longestTarget(p.targets)), ...olas.map((o) => o.minutes));
      if (longest > 0 && !fitsCalendar(cal, app.now(), longest)) throw invalid(input.hours !== undefined ? "hours" : "holidays", "NOT_ALLOWED");
    }
    await audit(tx, { actor, requestId }, {
      action: "business_calendar.updated",
      targetType: "business_calendar",
      targetId: row.publicId,
      before: { name: row.name, timezone: row.timezone, hours: row.hours },
      after: { name: updated.name, timezone: updated.timezone, hours: updated.hours, holidays: input.holidays?.length },
    });
    return calendarView(tx, updated);
  });
}

// ── 관리자: SLA 정책 ───────────────────────────────────────────

const minutes = z.number().int().min(1).max(525_600);
const pair = z.strictObject({ response: minutes, resolution: minutes }).refine((p) => p.response <= p.resolution, { params: { code: "NOT_ALLOWED" } });
const targetsInput = z.strictObject({ p1: pair, p2: pair, p3: pair, p4: pair });
const policyShape = {
  name: text(100),
  customerId: uuid.nullable().optional(),
  calendarId: uuid,
  targets: targetsInput,
  warnPercent: z.number().int().min(50).max(95).optional(),
  pauseOnWaiting: z.boolean().optional(),
  escalationTeamId: uuid.nullable().optional(),
  escalationUserId: uuid.nullable().optional(),
};
export const policyInput = z.strictObject(policyShape);
export const policyPatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  ...policyShape,
  name: text(100).optional(),
  calendarId: uuid.optional(),
  targets: targetsInput.optional(),
  isActive: z.boolean().optional(),
});

async function resolvePolicyRefs(tx: Db, actor: Actor, input: Partial<z.infer<typeof policyPatch>>) {
  const out: Partial<Policy> = {};
  const org = actor.organizationId;
  if (input.customerId !== undefined) {
    if (input.customerId === null) out.customerId = null;
    else {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.publicId, input.customerId), eq(customers.organizationId, org)));
      if (!c) throw invalid("customerId", "NOT_ALLOWED");
      out.customerId = c.id;
    }
  }
  if (input.calendarId !== undefined) out.calendarId = (await ownCalendar(tx, actor, input.calendarId).catch(() => Promise.reject(invalid("calendarId", "NOT_ALLOWED")))).id;
  if (input.escalationTeamId !== undefined) {
    if (input.escalationTeamId === null) out.escalationTeamId = null;
    else {
      const [team] = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.publicId, input.escalationTeamId), eq(teams.organizationId, org)));
      if (!team) throw invalid("escalationTeamId", "NOT_ALLOWED");
      out.escalationTeamId = team.id;
    }
  }
  if (input.escalationUserId !== undefined) {
    if (input.escalationUserId === null) out.escalationUserId = null;
    else {
      const [user] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.publicId, input.escalationUserId), eq(users.organizationId, org), inArray(users.role, ["admin", "agent"]), eq(users.status, "active")));
      if (!user) throw invalid("escalationUserId", "NOT_ALLOWED");
      out.escalationUserId = user.id;
    }
  }
  if (input.name !== undefined) out.name = input.name;
  if (input.targets !== undefined) out.targets = input.targets as SlaTargets;
  if (input.warnPercent !== undefined) out.warnPercent = input.warnPercent;
  if (input.pauseOnWaiting !== undefined) out.pauseOnWaiting = input.pauseOnWaiting;
  if (input.isActive !== undefined) out.isActive = input.isActive;
  return out;
}

/** 정책의 가장 긴 목표(업무분). */
const longestTarget = (targets: SlaTargets) => Math.max(...Object.values(targets).flatMap((pair) => [pair.response, pair.resolution]));

/** 목표가 그 캘린더의 영업 구간으로 닿을 수 있어야 한다(코드·상태 정의서 14.1). 닿지 않으면 기한을 계산할 수 없다. */
async function assertTargetsFit(app: App, tx: Db, calendarId: number, targets: SlaTargets) {
  if (!fitsCalendar(await loadCalendar(tx, calendarId), app.now(), longestTarget(targets))) throw invalid("targets", "NOT_ALLOWED");
}

async function scopeTaken(tx: Db, organizationId: number, customerId: number | null, exceptId = 0) {
  const [row] = await tx
    .select({ id: slaPolicies.id })
    .from(slaPolicies)
    .where(and(eq(slaPolicies.organizationId, organizationId), eq(slaPolicies.isActive, true), customerId ? eq(slaPolicies.customerId, customerId) : isNull(slaPolicies.customerId)));
  return !!row && row.id !== exceptId;
}

async function policyView(db: Db, p: Policy) {
  const [customer] = p.customerId ? await db.select().from(customers).where(eq(customers.id, p.customerId)) : [];
  const [calendar] = await db.select().from(businessCalendars).where(eq(businessCalendars.id, p.calendarId));
  const [team] = p.escalationTeamId ? await db.select().from(teams).where(eq(teams.id, p.escalationTeamId)) : [];
  const [user] = p.escalationUserId ? await db.select().from(users).where(eq(users.id, p.escalationUserId)) : [];
  return {
    id: p.publicId,
    name: p.name,
    customer: customer ? { id: customer.publicId, name: customer.name } : null,
    calendar: { id: calendar.publicId, name: calendar.name },
    targets: p.targets,
    warnPercent: p.warnPercent,
    pauseOnWaiting: p.pauseOnWaiting,
    escalationTeam: team ? { id: team.publicId, name: team.name } : null,
    escalationUser: user ? { id: user.publicId, name: user.name } : null,
    isActive: p.isActive,
    version: p.version,
  };
}

export async function listPolicies(app: App, actor: Actor) {
  const rows = await app.db.select().from(slaPolicies).where(eq(slaPolicies.organizationId, actor.organizationId)).orderBy(asc(slaPolicies.id));
  return Promise.all(rows.map((p) => policyView(app.db, p)));
}

export async function createPolicy(app: App, actor: Actor, input: z.infer<typeof policyInput>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const refs = await resolvePolicyRefs(tx, actor, input);
    if (await scopeTaken(tx, actor.organizationId, refs.customerId ?? null)) throw invalid("customerId", "DUPLICATE");
    await assertTargetsFit(app, tx, refs.calendarId!, input.targets as SlaTargets);
    const [row] = await tx
      .insert(slaPolicies)
      .values({ organizationId: actor.organizationId, name: input.name, calendarId: refs.calendarId!, targets: input.targets as SlaTargets, ...refs })
      .returning();
    await audit(tx, { actor, requestId }, { action: "sla_policy.created", targetType: "sla_policy", targetId: row.publicId, after: { name: row.name, targets: row.targets } });
    return policyView(tx, row);
  });
}

export async function updatePolicy(app: App, actor: Actor, publicId: string, input: z.infer<typeof policyPatch>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(slaPolicies)
      .where(and(eq(slaPolicies.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(slaPolicies.organizationId, actor.organizationId)))
      .for("update");
    if (!row) throw fail("RESOURCE_NOT_FOUND");
    if (row.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    const refs = await resolvePolicyRefs(tx, actor, input);
    const active = refs.isActive ?? row.isActive;
    const customerId = refs.customerId !== undefined ? refs.customerId : row.customerId;
    if (active && (await scopeTaken(tx, actor.organizationId, customerId, row.id))) throw invalid("customerId", "DUPLICATE");
    if (active && (refs.targets !== undefined || refs.calendarId !== undefined || !row.isActive)) {
      await assertTargetsFit(app, tx, refs.calendarId ?? row.calendarId, refs.targets ?? row.targets);
    }
    const [updated] = await tx.update(slaPolicies).set({ ...refs, version: row.version + 1, updatedAt: app.now() }).where(eq(slaPolicies.id, row.id)).returning();
    await audit(tx, { actor, requestId }, {
      action: "sla_policy.updated",
      targetType: "sla_policy",
      targetId: row.publicId,
      before: { name: row.name, targets: row.targets, warnPercent: row.warnPercent, pauseOnWaiting: row.pauseOnWaiting, isActive: row.isActive },
      after: { name: updated.name, targets: updated.targets, warnPercent: updated.warnPercent, pauseOnWaiting: updated.pauseOnWaiting, isActive: updated.isActive },
    });
    return policyView(tx, updated);
  });
}

