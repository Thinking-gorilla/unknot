import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { organizations, replyDrafts, teams, tickets, users } from "../db/schema";
import { fail } from "../http/errors";
import { TRANSFER_ATTENTION } from "./development";
import { slaCondition } from "./sla-state";
import { ticketScope } from "./scope";
import { localDate } from "./ticket-ops";
import { AGE_BUCKETS, ageCondition, onLocalDate, staffConditions, type StaffFilters } from "./tickets";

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

  const age: Record<string, number> = {};
  for (const bucket of AGE_BUCKETS) age[bucket] = await count(open, ageCondition(bucket, now));

  const today = localDate(now, org.timezone);
  const last7Days = [];
  for (let i = 6; i >= 0; i--) {
    const day = localDate(new Date(now.getTime() - i * 86_400_000), org.timezone);
    last7Days.push({
      date: day,
      created: await count(onLocalDate(tickets.createdAt, org.timezone, day)),
      resolved: await count(onLocalDate(tickets.resolvedAt, org.timezone, day)),
    });
  }

  return {
    computedAt: now.toISOString(),
    timezone: org.timezone,
    statusByTeam: [...statusByTeam.values()],
    now: {
      open: await count(open),
      unassigned: await count(open, isNull(tickets.assigneeUserId)),
      waiting: await count(eq(tickets.status, "waiting_for_requester")),
      slaWarning: await count(slaCondition("warning", now)),
      slaBreached: await count(slaCondition("breached", now)),
    },
    age,
    today: {
      created: await count(onLocalDate(tickets.createdAt, org.timezone, today)),
      resolved: await count(onLocalDate(tickets.resolvedAt, org.timezone, today)),
    },
    last7Days,
    blocked: {
      pendingDrafts: await count(sql`exists (select 1 from ${replyDrafts} where ${replyDrafts.ticketId} = ${tickets.id} and ${replyDrafts.status} = 'pending')`),
      reopenRequests: await count(isNotNull(tickets.reopenRequestedAt)),
      transfers: await count(open, TRANSFER_ATTENTION),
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
