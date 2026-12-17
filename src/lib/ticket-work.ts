export const TICKET_WORK_PHASES = ["analysis", "implementation", "verification", "deployment", "other"] as const;
export type TicketWorkPhase = (typeof TICKET_WORK_PHASES)[number];

export const TICKET_WORK_PHASE_NAMES: Record<TicketWorkPhase, string> = {
  analysis: "원인 분석",
  implementation: "수정",
  verification: "검증",
  deployment: "배포",
  other: "기타",
};

export type TicketWorkSummary = {
  totalMinutes: number;
  byPhase: { phase: TicketWorkPhase | null; minutes: number }[];
  elapsedSeconds: number;
  through: "now" | "resolved" | "closed";
};

export function ticketElapsed(
  ticket: { status: string; createdAt: Date; resolvedAt: Date | null; closedAt: Date | null },
  now: Date,
  closedFromResolved: boolean,
): Pick<TicketWorkSummary, "elapsedSeconds" | "through"> {
  const resolution = ticket.status === "resolved" || closedFromResolved ? ticket.resolvedAt : null;
  const closure = ticket.status === "closed" ? ticket.closedAt : null;
  return {
    elapsedSeconds: Math.max(0, Math.floor(((resolution ?? closure ?? now).getTime() - ticket.createdAt.getTime()) / 1000)),
    through: resolution ? "resolved" : closure ? "closed" : "now",
  };
}
