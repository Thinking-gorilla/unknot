import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { ticketDeadlines, tickets } from "../db/schema";
import type { Db } from "./accounts";

/** 기한 상태(코드·상태 정의서 14.3). 목록 거르기와 운영 현황이 같은 조건을 쓰도록 이 파일에 둔다. */
export type DeadlineState = "met" | "paused" | "breached" | "warning" | "on_track";
type Deadline = typeof ticketDeadlines.$inferSelect;

export function deadlineState(d: Pick<Deadline, "metAt" | "pausedAt" | "warnAt" | "dueAt">, now: Date): DeadlineState {
  if (d.metAt) return "met";
  if (d.pausedAt) return "paused";
  if (now >= d.dueAt) return "breached";
  if (now >= d.warnAt) return "warning";
  return "on_track";
}

const running = sql`${ticketDeadlines.metAt} is null and ${ticketDeadlines.pausedAt} is null`;
const breachedExists = (now: Date) =>
  sql`exists (select 1 from ${ticketDeadlines} where ${ticketDeadlines.ticketId} = ${tickets.id} and ${running} and ${ticketDeadlines.dueAt} <= ${now.toISOString()}::timestamptz)`;
const warningExists = (now: Date) =>
  sql`exists (select 1 from ${ticketDeadlines} where ${ticketDeadlines.ticketId} = ${tickets.id} and ${running} and ${ticketDeadlines.warnAt} <= ${now.toISOString()}::timestamptz and ${ticketDeadlines.dueAt} > ${now.toISOString()}::timestamptz)`;
const openTicket = sql`${tickets.status} not in ('resolved', 'closed')`;

/** 초과: 열린 티켓의 어느 한 기한이라도 초과. 임박: 초과한 기한은 없고 하나라도 경고 구간. */
export function slaCondition(kind: "warning" | "breached", now: Date): SQL {
  return kind === "breached" ? and(openTicket, breachedExists(now))! : and(openTicket, warningExists(now), sql`not ${breachedExists(now)}`)!;
}

/** 담당자 상세의 요약: 가장 급한 미충족 기한. */
export async function slaSummary(db: Db, ticketId: number, now: Date) {
  const rows = await db.select().from(ticketDeadlines).where(eq(ticketDeadlines.ticketId, ticketId)).orderBy(asc(ticketDeadlines.dueAt));
  const open = rows.filter((d) => !d.metAt);
  if (!rows.length) return null;
  if (!open.length) return { state: "met" as DeadlineState, dueAt: null };
  const first = open[0];
  return { state: deadlineState(first, now), dueAt: first.dueAt.toISOString() };
}
