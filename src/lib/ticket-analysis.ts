export const ANALYSIS_CATEGORIES = ["process", "configuration", "suspected_bug", "improvement", "insufficient_information"] as const;
export type AnalysisCategory = (typeof ANALYSIS_CATEGORIES)[number];

export const ANALYSIS_CATEGORY_NAMES: Record<AnalysisCategory, string> = {
  process: "업무 절차·사용 방법",
  configuration: "설정·권한",
  suspected_bug: "버그 의심",
  improvement: "개선 요청",
  insufficient_information: "정보 부족",
};

export type AnalysisRepository = { id: string; label: string; fullName: string; role: "primary" | "check"; reason: string };
export type AnalysisIssue = { repositoryId: string; repository: string; number: number; title: string; url: string };
export type TicketAnalysis = {
  category: AnalysisCategory;
  cause: string;
  solution: string;
  checks: string[];
  question: string | null;
  draft: { title: string; summary: string } | null;
  repositories: AnalysisRepository[];
  issues: AnalysisIssue[];
  references: { title: string; slug: string }[];
  issueLookupIncomplete: boolean;
  projectId: number | null;
  inputKey: string;
};

export type AnalysisView = Omit<TicketAnalysis, "projectId" | "inputKey"> & { current: boolean };
export type AnalysisDraft = { runId: string; repositoryId: string; title: string; summary: string };
