export const PROJECT_TABS = ["overview", "timeline", "board", "calendar", "list", "development", "releases"] as const;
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
