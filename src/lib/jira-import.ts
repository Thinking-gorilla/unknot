import type { JiraIssue } from "../../packages/cli/src/shared/jira";

/** Jira 이슈 가져오기(API 명세 27장). 서버와 화면이 같은 값을 쓴다. */
export type JiraIssueView = JiraIssue & { taskId: string | null };
export type JiraIssuePage = { items: JiraIssueView[]; nextCursor: string | null };
export type JiraImportResult = { created: { key: string; taskId: string }[]; skipped: string[]; failed: string[] };
export const JIRA_STATUS_FILTERS = { open: "완료 전", todo: "할 일", in_progress: "진행 중", done: "완료", all: "전체" } as const;
export type JiraStatusFilter = keyof typeof JIRA_STATUS_FILTERS;
export const JIRA_IMPORT_MAX = 50;
