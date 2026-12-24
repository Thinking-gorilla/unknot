import { and, eq, isNotNull, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { organizations, replyDrafts, teams, tickets, users } from "../db/schema";
import { fail } from "../http/errors";
import { TRANSFER_ATTENTION } from "./development";
import { slaCondition } from "./sla-state";
import { ticketScope } from "./scope";
import { localDate } from "./ticket-ops";
import { AGE_BUCKETS, ageCondition, staffConditions, type StaffFilters } from "./tickets";

const OPEN_STATUSES = ["new", "in_progress", "waiting_for_requester"] as const;
const assignee = alias(users, "assignee");

/**
 * 운영 현황(F-26, API 명세 13.9). 숫자마다 목록 조건(links)을 함께 주고,
 * 그 조건은 목록 API 가 쓰는 거르기(staffConditions)와 같은 함수로 센다.
 */
export async function queueSummary(app: App, actor: Actor, filters: Pick<StaffFilters, "team" | "customer" | "type">) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const [org] = await app.db.select().from(organizations).where(eq(organizations.id, actor.organizationId));
  const now = app.now();
  const base: SQL[] = [await ticketScope(app.db, actor), ...(await staffConditions(app, actor, filters))];
  const open = sql`${tickets.status} not in ('resolved', 'closed')`;
  const count = async (...extra: (SQL | undefined)[]) => {
    const [row] = await app.db.select({ n: sql<number>`count(*)::int` }).from(tickets).where(and(...base, ...extra));
    return row.n;
  };
  const params = new URLSearchParams({ scope: "all" });
  if (filters.team) params.set("team", filters.team);
  if (filters.customer) params.set("customer", filters.customer);
  if (filters.type?.length) params.set("type", filters.type.join(","));
  const link = (extra: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `/tickets?${p.toString()}`;
  };

  const byTeam = await app.db
    .select({ teamId: teams.publicId, teamName: teams.name, status: tickets.status, n: sql<number>`count(*)::int` })
    .from(tickets)
    .leftJoin(teams, eq(teams.id, tickets.teamId))
    .where(and(...base, open))
    .groupBy(teams.publicId, teams.name, tickets.status);
  const statusByTeam = new Map<string, { team: { id: string; name: string } | null; counts: Record<string, number> }>();
  for (const row of byTeam) {
    const key = row.teamId ?? "none";
    const entry = statusByTeam.get(key) ?? { team: row.teamId ? { id: row.teamId, name: row.teamName! } : null, counts: Object.fromEntries(OPEN_STATUSES.map((s) => [s, 0])) };
    entry.counts[row.status] = row.n;
    statusByTeam.set(key, entry);
  }

  const byAssigneeRows = await app.db
    .select({ id: assignee.publicId, name: assignee.name, status: tickets.status, n: sql<number>`count(*)::int` })
    .from(tickets)
    .innerJoin(assignee, eq(assignee.id, tickets.assigneeUserId))
    .where(and(...base, open))
    .groupBy(assignee.publicId, assignee.name, tickets.status);
  const byAssignee = new Map<string, { assignee: { id: string; name: string }; counts: Record<string, number> }>();
  for (const row of byAssigneeRows) {
    const entry = byAssignee.get(row.id) ?? { assignee: { id: row.id, name: row.name }, counts: Object.fromEntries(OPEN_STATUSES.map((s) => [s, 0])) };
    entry.counts[row.status] = row.n;
    byAssignee.set(row.id, entry);
  }

  // 열린 티켓의 숫자는 한 번 훑어서 함께 센다(조건마다 따로 세지 않는다).
  const filtered = (condition: SQL) => sql<number>`count(*) filter (where ${condition})::int`;
  const [openCounts] = await app.db
    .select({
      open: sql<number>`count(*)::int`,
      unassigned: filtered(isNull(tickets.assigneeUserId)),
      waiting: filtered(eq(tickets.status, "waiting_for_requester")),
      transfers: filtered(TRANSFER_ATTENTION),
      ...Object.fromEntries(AGE_BUCKETS.map((bucket) => [`age_${bucket}`, filtered(ageCondition(bucket, now))])),
    })
    .from(tickets)
    .where(and(...base, open));
  const counted = openCounts as unknown as Record<string, number>;
  const age: Record<string, number> = Object.fromEntries(AGE_BUCKETS.map((bucket) => [bucket, counted[`age_${bucket}`]]));

  // 최근 7일의 접수·해결은 날짜 범위로 한 번에 읽어 조직 시간대의 날짜별로 묶는다(시각 인덱스를 쓴다).
  const today = localDate(now, org.timezone);
  const days = [6, 5, 4, 3, 2, 1, 0].map((i) => localDate(new Date(now.getTime() - i * 86_400_000), org.timezone));
  const perDay = async (column: AnyColumn) => {
    const day = sql<string>`(${column} at time zone ${org.timezone})::date::text`;
    const rows = await app.db
      .select({ day, n: sql<number>`count(*)::int` })
      .from(tickets)
      .where(and(...base, sql`${column} >= (${days[0]}::date::timestamp at time zone ${org.timezone})`, sql`${column} < ((${today}::date + 1)::timestamp at time zone ${org.timezone})`))
      // 시간대가 매개변수라 같은 식을 다시 쓰면 다른 식으로 본다. 첫 번째 출력 칸으로 묶는다.
      .groupBy(sql`1`);
    return new Map(rows.map((row) => [row.day, row.n]));
  };
  const createdPerDay = await perDay(tickets.createdAt);
  const resolvedPerDay = await perDay(tickets.resolvedAt);
  const last7Days = days.map((date) => ({ date, created: createdPerDay.get(date) ?? 0, resolved: resolvedPerDay.get(date) ?? 0 }));

  return {
    computedAt: now.toISOString(),
    timezone: org.timezone,
    statusByTeam: [...statusByTeam.values()],
    now: {
      open: counted.open,
      unassigned: counted.unassigned,
      waiting: counted.waiting,
      slaWarning: await count(slaCondition("warning", now)),
      slaBreached: await count(slaCondition("breached", now)),
    },
    age,
    today: { created: createdPerDay.get(today) ?? 0, resolved: resolvedPerDay.get(today) ?? 0 },
    last7Days,
    blocked: {
      pendingDrafts: await count(sql`exists (select 1 from ${replyDrafts} where ${replyDrafts.ticketId} = ${tickets.id} and ${replyDrafts.status} = 'pending')`),
      reopenRequests: await count(isNotNull(tickets.reopenRequestedAt)),
      transfers: counted.transfers,
    },
    byAssignee: [...byAssignee.values()],
    links: {
      open: link({ open: "true" }),
      unassigned: link({ open: "true", assignee: "none" }),
      waiting: link({ status: "waiting_for_requester" }),
      slaWarning: link({ open: "true", sla: "warning" }),
      slaBreached: link({ open: "true", sla: "breached" }),
      age: Object.fromEntries(AGE_BUCKETS.map((b) => [b, link({ open: "true", age: b })])),
      createdToday: link({ createdOn: today }),
      resolvedToday: link({ resolvedOn: today }),
      pendingDrafts: link({ drafts: "pending" }),
      reopenRequests: link({ reopenRequested: "true" }),
      transfers: link({ open: "true", transfer: "attention" }),
    },
  };
}
