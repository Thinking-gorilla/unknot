import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { businessCalendars, olaPolicies, olaSpans, organizations, teams, tickets, type SpanEnd } from "../db/schema";
import { ApiError, fail, type FieldError } from "../http/errors";
import { uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { addBusinessMinutesCapped, DEFAULT_HOURS, fitsCalendar, type Calendar } from "./business-time";
import { iso } from "./paging";
import { loadCalendar } from "./sla";
import { findVisible } from "./ticket-core";

/** 팀별 OLA(코드·상태 정의서 18.4, API 명세 22.4). */

type Ticket = typeof tickets.$inferSelect;
const DONE = new Set(["resolved", "closed"]);

async function calendarOf(db: Db, organizationId: number, calendarId: number | null): Promise<Calendar> {
  if (calendarId) return loadCalendar(db, calendarId);
  const [org] = await db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, organizationId));
  return { timezone: org.timezone, hours: DEFAULT_HOURS, holidays: new Set() };
}

async function openSpan(app: App, tx: Db, ticket: Ticket, teamId: number) {
  const now = app.now();
  const [policy] = await tx
    .select()
    .from(olaPolicies)
    .where(and(eq(olaPolicies.teamId, teamId), eq(olaPolicies.isActive, true)));
  const dueAt = policy ? addBusinessMinutesCapped(await calendarOf(tx, ticket.organizationId, policy.calendarId), now, policy.targetMinutes) : null;
  await tx.insert(olaSpans).values({ ticketId: ticket.id, teamId, startedAt: now, targetMinutes: policy?.targetMinutes ?? null, dueAt });
}

/**
 * 티켓이 바뀐 뒤 팀 구간을 맞춘다. ticket-ops 의 save 와 접수 배정(routeNewTicket)이 부른다.
 * 같은 팀 안의 담당자 변경은 구간을 만들지 않는다.
 */
export async function syncOla(app: App, tx: Db, after: Ticket) {
  const [open] = await tx
    .select()
    .from(olaSpans)
    .where(and(eq(olaSpans.ticketId, after.id), isNull(olaSpans.endedAt)))
    .for("update");
  const active = after.teamId !== null && !DONE.has(after.status);
  if (open && active && open.teamId === after.teamId) return;
  if (open) {
    const reason: SpanEnd = after.teamId === null ? "unassigned" : after.teamId !== open.teamId ? "handoff" : after.status === "resolved" ? "resolved" : "closed";
    await tx.update(olaSpans).set({ endedAt: app.now(), endReason: reason }).where(eq(olaSpans.id, open.id));
  }
  if (active) await openSpan(app, tx, after, after.teamId!);
}

function stateOf(span: typeof olaSpans.$inferSelect, now: Date) {
  if (!span.dueAt) return "no_target" as const;
  const end = span.endedAt ?? now;
  if (end > span.dueAt) return "breached" as const;
  return span.endedAt ? ("met" as const) : ("running" as const);
}

export async function ticketOla(app: App, actor: Actor, ticketPublicId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId));
  const rows = await app.db
    .select({ span: olaSpans, team: teams })
    .from(olaSpans)
    .innerJoin(teams, eq(teams.id, olaSpans.teamId))
    .where(eq(olaSpans.ticketId, ticket.id))
    .orderBy(asc(olaSpans.startedAt), asc(olaSpans.id));
  const now = app.now();
  return {
    spans: rows.map(({ span, team }) => ({
      team: { id: team.publicId, name: team.name },
      startedAt: iso(span.startedAt),
      endedAt: iso(span.endedAt),
      endReason: span.endReason,
      targetMinutes: span.targetMinutes,
      dueAt: iso(span.dueAt),
      state: stateOf(span, now),
    })),
  };
}

// ── 관리자: OLA 정책 ────────────────────────────────────────────

export const olaPoliciesInput = z.strictObject({
  items: z.array(z.strictObject({ teamId: uuid, targetMinutes: z.number().int().min(1).max(525600), calendarId: uuid.nullable().optional(), isActive: z.boolean() })).max(100),
});

export async function listOlaPolicies(app: App, actor: Actor, db: Db = app.db) {
  const rows = await db
    .select({ policy: olaPolicies, team: teams, calendar: businessCalendars })
    .from(olaPolicies)
    .innerJoin(teams, eq(teams.id, olaPolicies.teamId))
    .leftJoin(businessCalendars, eq(businessCalendars.id, olaPolicies.calendarId))
    .where(eq(olaPolicies.organizationId, actor.organizationId))
    .orderBy(asc(teams.name));
  return {
    items: rows.map((r) => ({
      team: { id: r.team.publicId, name: r.team.name },
      targetMinutes: r.policy.targetMinutes,
      calendar: r.calendar ? { id: r.calendar.publicId, name: r.calendar.name } : null,
      isActive: r.policy.isActive,
    })),
  };
}

export async function putOlaPolicies(app: App, actor: Actor, input: z.infer<typeof olaPoliciesInput>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const before = await listOlaPolicies(app, actor, tx);
    const fields: FieldError[] = [];
    if (new Set(input.items.map((i) => i.teamId)).size !== input.items.length) fields.push({ field: "teamId", code: "DUPLICATE" });
    const teamRows = input.items.length
      ? await tx
          .select()
          .from(teams)
          .where(and(eq(teams.organizationId, actor.organizationId), inArray(teams.publicId, input.items.map((i) => i.teamId))))
      : [];
    const calIds = input.items.map((i) => i.calendarId).filter((v): v is string => !!v);
    const calRows = calIds.length
      ? await tx
          .select()
          .from(businessCalendars)
          .where(and(eq(businessCalendars.organizationId, actor.organizationId), inArray(businessCalendars.publicId, calIds)))
      : [];
    const rows: (typeof olaPolicies.$inferInsert)[] = [];
    for (const item of input.items) {
      const team = teamRows.find((t) => t.publicId === item.teamId);
      const calendar = item.calendarId ? calRows.find((c) => c.publicId === item.calendarId) : null;
      if (!team) fields.push({ field: "teamId", code: "NOT_ALLOWED" });
      if (item.calendarId && !calendar) fields.push({ field: "calendarId", code: "NOT_ALLOWED" });
      if (team && (!item.calendarId || calendar)) {
        // 목표가 그 캘린더의 영업 구간으로 닿을 수 있어야 한다(코드·상태 정의서 14.1).
        if (item.isActive && !fitsCalendar(await calendarOf(tx, actor.organizationId, calendar?.id ?? null), app.now(), item.targetMinutes)) {
          fields.push({ field: "targetMinutes", code: "NOT_ALLOWED" });
        }
        rows.push({ teamId: team.id, organizationId: actor.organizationId, targetMinutes: item.targetMinutes, calendarId: calendar?.id ?? null, isActive: item.isActive, updatedAt: app.now() });
      }
    }
    if (fields.length) throw new ApiError("VALIDATION_FAILED", { fields: [...new Map(fields.map((f) => [f.field, f])).values()] });
    await tx.delete(olaPolicies).where(eq(olaPolicies.organizationId, actor.organizationId));
    if (rows.length) await tx.insert(olaPolicies).values(rows);
    const after = await listOlaPolicies(app, actor, tx);
    const [org] = await tx.select({ publicId: organizations.publicId }).from(organizations).where(eq(organizations.id, actor.organizationId));
    await audit(tx, { actor, requestId }, { action: "ola_policies.updated", targetType: "organization", targetId: org.publicId, before, after });
    return after;
  });
}
