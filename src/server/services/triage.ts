import { and, eq, isNull, or, sql } from "drizzle-orm";
import { assignmentRules, teamMembers, teams, users, type Impact, type Priority, type TicketType, type Urgency } from "../db/schema";
import type { Db } from "./accounts";

export const URGENCIES = ["low", "medium", "high", "critical"] as const;
export const IMPACTS = ["low", "medium", "high"] as const;
export const PRIORITIES = ["p1", "p2", "p3", "p4"] as const;

/** 우선순위 산정표(코드·상태 정의서 9.1). 운영 정책으로 바꿀 때는 이 표만 고친다. */
const MATRIX: Record<Urgency, Record<Impact, Priority>> = {
  critical: { low: "p2", medium: "p1", high: "p1" },
  high: { low: "p3", medium: "p2", high: "p1" },
  medium: { low: "p4", medium: "p3", high: "p2" },
  low: { low: "p4", medium: "p4", high: "p3" },
};

export const priorityOf = (urgency: Urgency, impact: Impact): Priority => MATRIX[urgency][impact];

/**
 * 접수할 때 쓸 기본 배정(테이블 정의서 9장 assignment_rules).
 * 프로젝트·유형 모두 맞는 규칙 → 프로젝트만 → 유형만 → 기본 규칙 순으로 하나를 고른다.
 * 비활성 팀이면 그 규칙을 건너뛰고, 담당자가 비활성이거나 팀 구성원이 아니면 팀만 정한다.
 */
export async function defaultAssignment(db: Db, ticket: { organizationId: number; projectId: number | null; type: TicketType }) {
  const rows = await db
    .select({ rule: assignmentRules, teamActive: teams.isActive })
    .from(assignmentRules)
    .innerJoin(teams, eq(teams.id, assignmentRules.teamId))
    .where(
      and(
        eq(assignmentRules.organizationId, ticket.organizationId),
        ticket.projectId ? or(isNull(assignmentRules.projectId), eq(assignmentRules.projectId, ticket.projectId)) : isNull(assignmentRules.projectId),
        or(isNull(assignmentRules.ticketType), eq(assignmentRules.ticketType, ticket.type)),
      ),
    );
  const rank = (r: typeof assignmentRules.$inferSelect) => (r.projectId ? 2 : 0) + (r.ticketType ? 1 : 0);
  const chosen = rows.filter((r) => r.teamActive).sort((a, b) => rank(b.rule) - rank(a.rule))[0]?.rule;
  if (!chosen) return { teamId: null, assigneeUserId: null };
  let assigneeUserId: number | null = null;
  if (chosen.assigneeUserId) {
    const [ok] = await db
      .select({ id: users.id })
      .from(users)
      .innerJoin(teamMembers, and(eq(teamMembers.userId, users.id), eq(teamMembers.teamId, chosen.teamId)))
      .where(and(eq(users.id, chosen.assigneeUserId), eq(users.status, "active"), sql`${users.role} in ('admin', 'agent')`));
    if (ok) assigneeUserId = ok.id;
  }
  return { teamId: chosen.teamId, assigneeUserId };
}
