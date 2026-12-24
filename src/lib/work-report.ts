import type { TicketRelease } from "@/lib/ticket-release";
import type { TicketWorkPhase } from "@/lib/ticket-work";

// GET /reports/work 가 돌려주는 월간 투입 내역을 화면이 읽는 모양으로 적는다.
// 화면 코드가 서버 모듈(src/server)을 가져오지 않게 여기에 둔다.
// 서버가 돌려주는 값과 어긋나면 tests/unit/wire-types.test.ts 가 타입 검사에서 잡는다.

export type WorkReportTotals = { created: number; resolved: number; recordedResolved: number; minutes: number; ratings: number; ratingSum: number };

export type WorkReport = {
  month: string;
  timezone: string;
  totals: WorkReportTotals;
  groups: { id: string | null; name: string; totals: WorkReportTotals }[];
  items: {
    id: string;
    number: string;
    title: string;
    created: boolean;
    resolved: boolean;
    minutes: number;
    department: string | null;
    departmentId: string | null;
    phases: { phase: TicketWorkPhase | null; minutes: number }[];
    recorded: boolean;
    release: TicketRelease | null;
    /** 담당자 화면에서만 온다: QA·운영 반영을 기다린 시간. */
    wait?: { qaMinutes: number | null; deployMinutes: number | null };
  }[];
  phases: { phase: TicketWorkPhase | null; label: string; minutes: number }[];
};
