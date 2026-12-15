import { and, eq, inArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { customers, githubTransfers, organizations, teams, ticketDeadlines, tickets, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { csv } from "../http/input";
import { ticketScope } from "./scope";
import { localDate } from "./ticket-ops";
import { staffConditions, type StaffFilters } from "./tickets";

/**
 * 서비스 리포트(F-27, API 명세 24.1, 코드·상태 정의서 20.1).
 * 운영 현황이 지금의 미처리 건을 본다면 리포트는 정한 기간의 처리 품질을 본다. 요청할 때마다 계산한다.
 */
export const REPORT_GROUPS = ["team", "assignee", "customer", "type", "priority", "channel"] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];
export const REPORT_MAX_DAYS = 366;
const DEFAULT_DAYS = 30;
const DAILY_LIMIT = 62;
const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ReportQuery = Pick<StaffFilters, "team" | "customer" | "type"> & { from?: string | null; to?: string | null; groupBy?: string | null };

/** 주소의 조회 값을 리포트 조건으로 읽는다. */
export const reportQuery = (query: URLSearchParams): ReportQuery => ({
  from: query.get("from"),
  to: query.get("to"),
  team: query.get("team"),
  customer: query.get("customer"),
  type: csv(query, "type"),
  groupBy: query.get("groupBy"),
});

const dayOf = (value: string) => Date.parse(`${value}T00:00:00Z`);
const addDays = (value: string, days: number) => new Date(dayOf(value) + days * DAY_MS).toISOString().slice(0, 10);
const validDate = (value: string) => DATE.test(value) && !Number.isNaN(dayOf(value)) && new Date(dayOf(value)).toISOString().slice(0, 10) === value;

function periodOf(query: ReportQuery, today: string) {
  for (const field of ["from", "to"] as const) {
    const value = query[field];
    if (value && !validDate(value)) throw invalid(field, "INVALID_FORMAT");
  }
  const to = query.to || (query.from ? addDays(query.from, DEFAULT_DAYS - 1) : today);
  const from = query.from || addDays(to, -(DEFAULT_DAYS - 1));
  const days = Math.round((dayOf(to) - dayOf(from)) / DAY_MS) + 1;
  if (days < 1 || days > REPORT_MAX_DAYS) throw invalid("to", "NOT_ALLOWED");
  return { from, to, days };
}

const minutes = (value: unknown) => (value === null || value === undefined ? null : Math.round(Number(value)));
const rate = (met: number, decided: number) => (decided ? Math.round((met / decided) * 10_000) / 10_000 : null);
const num = (value: unknown) => Number(value ?? 0);

export async function serviceReport(app: App, actor: Actor, query: ReportQuery) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const groupBy = (query.groupBy || "team") as ReportGroup;
  if (!REPORT_GROUPS.includes(groupBy)) throw invalid("groupBy", "NOT_ALLOWED");
  const [org] = await app.db.select().from(organizations).where(eq(organizations.id, actor.organizationId));
  const tz = org.timezone;
  const now = app.now();
  const period = periodOf(query, localDate(now, tz));
  const base: SQL[] = [await ticketScope(app.db, actor), ...(await staffConditions(app, actor, { team: query.team, customer: query.customer, type: query.type }))];

  // 조직 시간대의 날짜 경계를 시각으로 바꿔 비교한다(인덱스를 쓴다).
  const start = sql`(${period.from}::date::timestamp at time zone ${tz})`;
  const end = sql`((${period.to}::date + 1)::timestamp at time zone ${tz})`;
  const within = (column: AnyColumn | SQL) => sql`(${column} >= ${start} and ${column} < ${end})`;
  const created = within(tickets.createdAt);
  const resolved = within(tickets.resolvedAt);
  const responded = within(tickets.firstResponseAt);
  const touched = or(created, resolved, responded)!;
  const responseMinutes = sql`extract(epoch from (${tickets.firstResponseAt} - ${tickets.createdAt})) / 60.0`;
  const resolutionMinutes = sql`extract(epoch from (${tickets.resolvedAt} - ${tickets.createdAt})) / 60.0`;
  const firstTransfer = sql`(select min(${githubTransfers.createdAt}) from ${githubTransfers} where ${githubTransfers.ticketId} = ${tickets.id} and ${githubTransfers.status} = 'linked')`;
  const devMinutes = sql`extract(epoch from (${tickets.resolvedAt} - ${firstTransfer})) / 60.0`;

  const measures = {
    created: sql<number>`count(*) filter (where ${created})::int`,
    resolved: sql<number>`count(*) filter (where ${resolved})::int`,
    responded: sql<number>`count(*) filter (where ${responded})::int`,
    responseMedian: sql<number | null>`percentile_cont(0.5) within group (order by ${responseMinutes}) filter (where ${responded})`,
    resolutionMedian: sql<number | null>`percentile_cont(0.5) within group (order by ${resolutionMinutes}) filter (where ${resolved})`,
  };

  const [total] = await app.db
    .select({
      ...measures,
      reopened: sql<number>`count(*) filter (where ${resolved} and ${tickets.reopenCount} > 0)::int`,
      responseAverage: sql<number | null>`avg(${responseMinutes}) filter (where ${responded})`,
      responseP90: sql<number | null>`percentile_cont(0.9) within group (order by ${responseMinutes}) filter (where ${responded})`,
      resolutionAverage: sql<number | null>`avg(${resolutionMinutes}) filter (where ${resolved})`,
      resolutionP90: sql<number | null>`percentile_cont(0.9) within group (order by ${resolutionMinutes}) filter (where ${resolved})`,
      waitingAverage: sql<number | null>`avg(${tickets.waitingSeconds} / 60.0) filter (where ${resolved})`,
      devCount: sql<number>`count(*) filter (where ${resolved} and ${firstTransfer} is not null)::int`,
      devMedian: sql<number | null>`percentile_cont(0.5) within group (order by ${devMinutes}) filter (where ${resolved} and ${firstTransfer} is not null)`,
    })
    .from(tickets)
    .where(and(...base, touched));

  // SLA: 기간 안에 판정이 난 기한. 초과했으면 초과 시각, 아니면 충족 시각이 판정 시각이다.
  const decidedAt = sql`coalesce(${ticketDeadlines.breachedAt}, ${ticketDeadlines.metAt})`;
  const metOnTime = sql`(${ticketDeadlines.breachedAt} is null and ${ticketDeadlines.metAt} <= ${ticketDeadlines.dueAt})`;
  const slaMeasures = { decided: sql<number>`count(*)::int`, met: sql<number>`count(*) filter (where ${metOnTime})::int` };
  const slaRows = await app.db
    .select({ kind: ticketDeadlines.kind, ...slaMeasures })
    .from(ticketDeadlines)
    .innerJoin(tickets, eq(tickets.id, ticketDeadlines.ticketId))
    .where(and(...base, within(decidedAt)))
    .groupBy(ticketDeadlines.kind);
  const slaOf = (kind: "response" | "resolution") => {
    const row = slaRows.find((r) => r.kind === kind);
    const decided = num(row?.decided);
    const met = num(row?.met);
    return { decided, met, rate: rate(met, decided) };
  };

  // 추이: 62일까지 일별, 넘으면 주별(월요일 시작).
  const bucket = period.days <= DAILY_LIMIT ? "day" : "week";
  const bucketOf = (column: AnyColumn) =>
    bucket === "day" ? sql<string>`to_char((${column} at time zone ${tz})::date, 'YYYY-MM-DD')` : sql<string>`to_char(date_trunc('week', ${column} at time zone ${tz})::date, 'YYYY-MM-DD')`;
  const countBy = async (column: AnyColumn, condition: SQL) => {
    const key = bucketOf(column);
    // 시간대 값이 매개변수라 같은 식으로 인식되지 않으므로 첫 열 순서로 묶는다.
    const rows = await app.db.select({ key, n: sql<number>`count(*)::int` }).from(tickets).where(and(...base, condition)).groupBy(sql`1`);
    return new Map(rows.map((r) => [r.key, r.n]));
  };
  const createdBy = await countBy(tickets.createdAt, created);
  const resolvedBy = await countBy(tickets.resolvedAt, resolved);
  const items: { start: string; created: number; resolved: number }[] = [];
  if (bucket === "day") {
    for (let day = period.from; day <= period.to; day = addDays(day, 1)) items.push({ start: day, created: createdBy.get(day) ?? 0, resolved: resolvedBy.get(day) ?? 0 });
  } else {
    const monday = (value: string) => addDays(value, -((new Date(dayOf(value)).getUTCDay() + 6) % 7));
    for (let day = monday(period.from); day <= period.to; day = addDays(day, 7)) items.push({ start: day, created: createdBy.get(day) ?? 0, resolved: resolvedBy.get(day) ?? 0 });
  }

  // 묶어 보기. 내부 값으로 묶고 이름은 따로 찾는다.
  const column = { team: tickets.teamId, assignee: tickets.assigneeUserId, customer: tickets.customerId, type: tickets.type, priority: tickets.priority, channel: tickets.channel }[groupBy];
  const groupRows = await app.db
    .select({ key: sql<string | number | null>`${column}`, ...measures })
    .from(tickets)
    .where(and(...base, touched))
    .groupBy(column);
  const groupSla = await app.db
    .select({ key: sql<string | number | null>`${column}`, ...slaMeasures })
    .from(ticketDeadlines)
    .innerJoin(tickets, eq(tickets.id, ticketDeadlines.ticketId))
    .where(and(...base, within(decidedAt)))
    .groupBy(column);
  const named = groupBy === "team" || groupBy === "assignee" || groupBy === "customer";
  const ids = [...new Set([...groupRows, ...groupSla].map((r) => r.key).filter((k) => k !== null).map(Number))];
  const table = groupBy === "team" ? teams : groupBy === "assignee" ? users : customers;
  const names = named && ids.length ? await app.db.select({ id: table.id, publicId: table.publicId, name: table.name }).from(table).where(inArray(table.id, ids)) : [];
  const nameOf = new Map(names.map((n) => [n.id, n]));
  const keys = [...new Set([...groupRows, ...groupSla].map((r) => (r.key === null ? null : String(r.key))))];
  const groups = keys
    .map((key) => {
      const row = groupRows.find((r) => (r.key === null ? null : String(r.key)) === key);
      const sla = groupSla.find((r) => (r.key === null ? null : String(r.key)) === key);
      const label = key !== null && named ? nameOf.get(Number(key)) : null;
      return {
        key: key === null ? null : named ? (label?.publicId ?? null) : key,
        name: label?.name ?? null,
        created: num(row?.created),
        resolved: num(row?.resolved),
        firstResponseMedianMinutes: minutes(row?.responseMedian),
        resolutionMedianMinutes: minutes(row?.resolutionMedian),
        slaDecided: num(sla?.decided),
        slaMet: num(sla?.met),
        slaRate: rate(num(sla?.met), num(sla?.decided)),
      };
    })
    .sort((a, b) => b.created - a.created || b.resolved - a.resolved || String(a.name ?? a.key ?? "").localeCompare(String(b.name ?? b.key ?? "")));

  return {
    computedAt: now.toISOString(),
    timezone: tz,
    period,
    totals: { created: total.created, resolved: total.resolved, reopened: total.reopened, reopenRate: rate(total.reopened, total.resolved) },
    firstResponse: { count: total.responded, medianMinutes: minutes(total.responseMedian), averageMinutes: minutes(total.responseAverage), p90Minutes: minutes(total.responseP90) },
    resolution: {
      count: total.resolved,
      medianMinutes: minutes(total.resolutionMedian),
      averageMinutes: minutes(total.resolutionAverage),
      p90Minutes: minutes(total.resolutionP90),
      averageWaitingMinutes: minutes(total.waitingAverage),
    },
    sla: { response: slaOf("response"), resolution: slaOf("resolution") },
    devLeadTime: { count: total.devCount, medianMinutes: minutes(total.devMedian) },
    trend: { bucket, items },
    groupBy,
    groups,
  };
}

const GROUP_TITLES: Record<ReportGroup, string> = { team: "팀", assignee: "담당자", customer: "고객사", type: "유형", priority: "우선순위", channel: "접수 경로" };
const CODE_NAMES: Record<string, string> = {
  incident: "장애 신고",
  bug: "버그 신고",
  service_request: "서비스 요청",
  improvement: "개선 제안",
  p1: "P1 긴급",
  p2: "P2 높음",
  p3: "P3 보통",
  p4: "P4 낮음",
  portal: "포털",
  public_form: "공개 양식",
  widget: "위젯",
  email: "메일",
  api: "API",
  monitoring: "모니터링",
};

/** 수식으로 읽히는 값을 막고 쉼표·따옴표·줄바꿈을 감싼다. */
function cell(value: string | number | null) {
  if (value === null) return "";
  const text = typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 묶어 보기 표를 CSV 로. 엑셀이 한글을 읽도록 BOM 을 붙인다. */
export async function serviceReportCsv(app: App, actor: Actor, query: ReportQuery) {
  const report = await serviceReport(app, actor, query);
  const header = [GROUP_TITLES[report.groupBy], "접수", "해결", "첫 응답 중앙값(분)", "해결 중앙값(분)", "SLA 판정", "SLA 충족", "SLA 준수율(%)"];
  const lines = report.groups.map((g) =>
    [
      g.name ?? (g.key ? (CODE_NAMES[g.key] ?? g.key) : "없음"),
      g.created,
      g.resolved,
      g.firstResponseMedianMinutes,
      g.resolutionMedianMinutes,
      g.slaDecided,
      g.slaMet,
      g.slaRate === null ? null : Math.round(g.slaRate * 1000) / 10,
    ]
      .map(cell)
      .join(","),
  );
  return { fileName: `service-report_${report.period.from}_${report.period.to}.csv`, body: `﻿${[header.map(cell).join(","), ...lines].join("\r\n")}\r\n` };
}
