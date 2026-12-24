/** 내 업무와 개인 계정 연결(API 명세 28장). 서버와 화면이 같은 값을 쓴다. */
export type MyAccounts = {
  jiraSite: string | null;
  jira: { email: string; name: string; connectedAt: string; usable: boolean } | null;
  github: string | null;
};
export type SourceState = "ok" | "unset" | "required" | "rejected" | "failed";
export type MyIssue = {
  source: "jira" | "github";
  url: string; key: string; title: string; status: string;
  category: "new" | "indeterminate" | "done";
  /** 가져올 수 있는 프로젝트. 이미 연결된 이슈면 비어 있을 수 있다. */
  projects: { id: string; name: string }[];
  /** 이미 연결된 다른 사람의 작업. */
  task: { id: string; projectId: string; title: string; assignee: string | null } | null;
};
export type MyIssues = { items: MyIssue[]; truncated: boolean; jira: SourceState; github: SourceState; failedRepositories: string[] };
export type MyImportResult = { created: { url: string; taskId: string }[]; skipped: string[]; failed: string[] };
export const MY_IMPORT_MAX = 50;
