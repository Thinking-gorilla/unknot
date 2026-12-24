/** 외부 서비스 연결(코드·상태 정의서 22장). 서버와 화면이 같은 값을 쓴다. */
export type ServiceName = "github" | "jira" | "anthropic";
export type CheckError = "rejected" | "model" | "unreachable" | "unreadable";

export type ServiceView = {
  service: ServiceName;
  source: "settings" | "env" | null;
  config: { appId?: string; slug?: string; clientId?: string; webhook?: boolean; missing?: string[]; site?: string; email?: string; account?: string; model?: string };
  version: number;
  checkedAt: string | null;
  checkError: CheckError | null;
};
export type JiraProjectView = { id: string; name: string; keys: string[]; source: "settings" | "env" | null };
export type AgentToolView = {
  id: string; name: string; repo: string; online: boolean; seenAt: string;
  tools: { provider: "codex" | "claude" | "gemini" | "ollama" | "lmstudio"; models: string[]; login?: boolean }[];
};
export type ServicesView = {
  services: ServiceView[];
  github: { callbackUrl: string; webhookUrl: string; webhookReachable: boolean };
  projects: JiraProjectView[];
  agents: AgentToolView[];
};

/** GitHub App이 가져야 할 저장소 권한. statuses·checks는 PR의 검사 결과를 읽을 때 함께 필요하다. */
export const GITHUB_PERMISSIONS: Record<string, "read" | "write"> = {
  issues: "write", pull_requests: "read", contents: "read", checks: "read", statuses: "read", deployments: "read", metadata: "read",
};
/** GitHub Projects 등록을 쓸 때만 필요한 조직 권한. 없어도 연결을 막지 않고 빠졌다고 알리지도 않는다. */
export const GITHUB_OPTIONAL_PERMISSIONS: Record<string, "read" | "write"> = { organization_projects: "write" };
/** 웹훅을 쓸 때 구독할 이벤트. 설치 변경 이벤트는 GitHub가 늘 보낸다. */
export const GITHUB_EVENTS = ["issues", "pull_request", "check_run", "deployment_status", "deployment_review", "release"];

/** 권한과 주소를 채운 GitHub App 등록 화면의 주소. 조직을 비우면 개인 계정에 만든다. */
export function githubRegistrationUrl(info: ServicesView["github"], owner: string) {
  const base = owner ? `https://github.com/organizations/${encodeURIComponent(owner)}/settings/apps/new` : "https://github.com/settings/apps/new";
  const query = new URLSearchParams({ name: "unknot", url: new URL(info.callbackUrl).origin, public: "false", request_oauth_on_install: "true" });
  query.append("callback_urls[]", info.callbackUrl);
  query.set("webhook_active", String(info.webhookReachable));
  for (const [name, level] of Object.entries({ ...GITHUB_PERMISSIONS, ...(owner ? GITHUB_OPTIONAL_PERMISSIONS : {}) })) query.set(name, level);
  if (info.webhookReachable) {
    query.set("webhook_url", info.webhookUrl);
    for (const event of GITHUB_EVENTS) query.append("events[]", event);
  }
  return `${base}?${query}`;
}
