import { csvBody } from "@/lib/csv";
import { and, eq, isNull, sql } from "drizzle-orm";
import { TICKET_WORK_PHASE_NAMES, type TicketWorkPhase } from "@/lib/ticket-work";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { customers, organizations, projects, tickets } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { uuid } from "../http/input";
import { ticketScope } from "./scope";
import { localDate } from "./ticket-ops";
import { ticketNumber } from "./tickets";

type ReportRow = {
  id: string; number: number; title: string; status: string;
  department_id: string | null; department_name: string | null;
  created: boolean; resolved: boolean; recorded: boolean;
  minutes: number; phases: { phase: TicketWorkPhase | null; minutes: number }[];
  ratings: number; rating_sum: number;
};

export async function workReport(app: App, actor: Actor, query: URLSearchParams) {
  const [organization] = await app.db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, actor.organizationId));
  const month = query.get("month") ?? localDate(app.now(), organization.timezone).slice(0, 7);
  if (!/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month)) throw invalid("month", "INVALID_FORMAT");
  const start = month + "-01";
  const own = !isStaff(actor.role);
  const projectId = query.get("project");
  if (own && projectId) throw fail("ACTION_NOT_ALLOWED");
  const department = query.get("department");
  if (own && department) throw fail("ACTION_NOT_ALLOWED");

  const projectFilter = projectId ? uuid.safeParse(projectId) : null;
  const departmentFilter = department && department !== "none" ? uuid.safeParse(department) : null;
  if (projectFilter?.success === false) throw invalid("project", "INVALID_FORMAT");
  if (departmentFilter?.success === false) throw invalid("department", "INVALID_FORMAT");

  const scope = await ticketScope(app.db, actor);
  const filter = and(scope,
    projectFilter?.success ? eq(projects.publicId, projectFilter.data) : undefined,
    departmentFilter?.success ? eq(customers.publicId, departmentFilter.data) : undefined,
    department === "none" ? isNull(tickets.customerId) : undefined,
    actor.role === "customer_admin" && actor.customerId ? eq(tickets.customerId, actor.customerId) : undefined,
  );
  const result = await app.db.execute<ReportRow>(sql`
    WITH period AS (
      SELECT ${start}::date AS work_from, (${start}::date + interval '1 month')::date AS work_to,
        (${start}::date::timestamp AT TIME ZONE ${organization.timezone}) AS entered_from,
        ((${start}::date + interval '1 month') AT TIME ZONE ${organization.timezone}) AS entered_to
    ), visible AS (
      SELECT tickets.id AS internal_id, tickets.public_id AS id, tickets.number, tickets.title, tickets.status,
        customers.public_id AS department_id, customers.name AS department_name, tickets.created_at, tickets.time_spent_minutes
      FROM tickets LEFT JOIN customers ON customers.id = tickets.customer_id
      LEFT JOIN projects ON projects.id = tickets.project_id WHERE ${filter}
    ), work AS (
      SELECT entry.ticket_id, entry.phase, sum(entry.minutes)::int AS minutes
      FROM visible JOIN time_entries entry ON entry.ticket_id = visible.internal_id CROSS JOIN period
      WHERE entry.voided_at IS NULL AND entry.work_date >= period.work_from AND entry.work_date < period.work_to
      GROUP BY entry.ticket_id, entry.phase
    ), effort AS (
      SELECT ticket_id, sum(minutes)::int AS minutes, jsonb_agg(jsonb_build_object('phase', phase, 'minutes', minutes) ORDER BY phase NULLS LAST) AS phases
      FROM work GROUP BY ticket_id
    ), resolutions AS (
      SELECT DISTINCT event.ticket_id FROM visible JOIN ticket_events event ON event.ticket_id = visible.internal_id CROSS JOIN period
      WHERE event.kind = 'status_changed' AND event.is_public AND event.detail->>'to' = 'resolved'
        AND event.occurred_at >= period.entered_from AND event.occurred_at < period.entered_to
    ), feedback AS (
      SELECT survey.ticket_id, count(*)::int AS ratings, sum(survey.rating)::int AS rating_sum
      FROM visible JOIN ticket_satisfaction survey ON survey.ticket_id = visible.internal_id CROSS JOIN period
      WHERE survey.created_at >= period.entered_from AND survey.created_at < period.entered_to GROUP BY survey.ticket_id
    )
    SELECT visible.id, visible.number, visible.title, visible.status, department_id, department_name,
      (created_at >= period.entered_from AND created_at < period.entered_to) AS created,
      resolutions.ticket_id IS NOT NULL AS resolved, time_spent_minutes > 0 AS recorded,
      coalesce(effort.minutes, 0) AS minutes, coalesce(effort.phases, '[]'::jsonb) AS phases,
      coalesce(feedback.ratings, 0) AS ratings, coalesce(feedback.rating_sum, 0) AS rating_sum
    FROM visible CROSS JOIN period LEFT JOIN effort ON effort.ticket_id = visible.internal_id
    LEFT JOIN resolutions ON resolutions.ticket_id = visible.internal_id LEFT JOIN feedback ON feedback.ticket_id = visible.internal_id
    WHERE (created_at >= period.entered_from AND created_at < period.entered_to) OR effort.ticket_id IS NOT NULL
      OR resolutions.ticket_id IS NOT NULL OR feedback.ticket_id IS NOT NULL
    ORDER BY visible.number DESC
  `);
  const initial = () => ({ created: 0, resolved: 0, recordedResolved: 0, minutes: 0, ratings: 0, ratingSum: 0 });
  const totals = initial();
  const phases = new Map<TicketWorkPhase | null, number>();
  const groups = new Map<string | null, { id: string | null; name: string; totals: ReturnType<typeof initial> }>();
  function count(target: ReturnType<typeof initial>, row: ReportRow) {
    target.created += Number(row.created);
    target.resolved += Number(row.resolved);
    target.recordedResolved += Number(row.resolved && row.recorded);
    target.minutes += row.minutes;
    target.ratings += row.ratings;
    target.ratingSum += row.rating_sum;
  }
  const items = result.rows.map((row) => {
    let group = groups.get(row.department_id);
    if (!group) {
      group = { id: row.department_id, name: row.department_name ?? "부서 미지정", totals: initial() };
      groups.set(row.department_id, group);
    }
    count(totals, row);
    count(group.totals, row);
    for (const phase of row.phases) phases.set(phase.phase, (phases.get(phase.phase) ?? 0) + phase.minutes);
    return { id: row.id, number: ticketNumber(row.number), title: row.title, created: row.created, resolved: row.resolved,
      minutes: row.minutes, department: row.department_name, departmentId: row.department_id, phases: row.phases, recorded: row.recorded };
  });
  return {
    month, timezone: organization.timezone, totals, groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "ko")), items,
    phases: [...phases].map(([phase, minutes]) => ({ phase, label: phase ? TICKET_WORK_PHASE_NAMES[phase] : "단계 미지정", minutes })),
  };
}

export type WorkReport = Awaited<ReturnType<typeof workReport>>;

export function csvResponse(fileName: string, rows: (string | number | null)[][]) {
  return new Response(csvBody(rows), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "no-store" },
  });
}
