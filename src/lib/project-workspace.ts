export const PROJECT_TABS = ["overview", "timeline", "board", "calendar", "list", "development", "releases", "connections"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
export type ProjectMilestone = { date: string; label: string; tab: ProjectTab };

export function projectMilestones(project: { qaDate: string | null; releaseDate: string | null; targetDate: string | null }): ProjectMilestone[] {
  const entries = [
    [project.qaDate, "검증 예정", "development"],
    [project.releaseDate, "운영 배포 예정", "releases"],
    [project.targetDate, "프로젝트 목표일", "overview"],
  ] as const;
  return entries.flatMap(([date, label, tab]) => date ? [{ date, label, tab }] : []).sort((a, b) => a.date.localeCompare(b.date));
}

export function projectTab(value: string | null): ProjectTab {
  if (value === "gantt") return "timeline";
  if (value === "deployments") return "releases";
  return PROJECT_TABS.find((tab) => tab === value) ?? "overview";
}

export type RequestFieldRule = { whenField: string; equals: string; field: string };

export function fieldVisible(field: string, rules: RequestFieldRule[], values: Record<string, unknown>) {
  const conditions = rules.filter((rule) => rule.field === field);
  return !conditions.length || conditions.some(({ whenField, equals }) =>
    String(values[whenField] ?? "").trim().toLowerCase() === equals.toLowerCase());
}

// ── 응답 모양 ───────────────────────────────────────────────────
// GET /projects/{id}/workspace 가 돌려주는 것을 화면이 읽는 모양으로 적는다.
// 화면 코드가 서버 모듈(src/server)을 가져오지 않게 여기에 둔다.
// 서버가 돌려주는 값과 어긋나면 tests/unit/wire-types.test.ts 가 타입 검사에서 잡는다.

/** 프로젝트에 연결된 티켓 한 줄(목록·달력·작업 편집의 상위 티켓 고르기). */
export type ProjectTicketRow = {
  id: string;
  number: string;
  title: string;
  status: string;
  priority: string;
  estimatedMinutes: number | null;
  minutes: number;
  createdAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  assignee: { id: string; name: string } | null;
  /** 접수부터 지금(또는 해결·종료)까지 걸린 시간. */
  elapsedSeconds: number;
  through: "now" | "resolved" | "closed";
};
export type ProjectTickets = { items: ProjectTicketRow[] };

/** 개발 보기(view=development): GitHub 로 이관한 티켓과 저장소별 이슈·PR·검사. */
export type ProjectDevelopment = {
  items: {
    id: string;
    number: string;
    title: string;
    qa: boolean;
    deploy: boolean;
    repositories: {
      id: string;
      name: string;
      status: string;
      issueUrl: string | null;
      issueNumber: number | null;
      pulls: { number: number; url: string; state: string; checks: { name: string; status: string; conclusion: string | null }[] }[];
    }[];
  }[];
  /** 다음 장의 기준(티켓 번호). 없으면 null. */
  next: string | null;
};
