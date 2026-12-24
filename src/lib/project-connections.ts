/** 프로젝트 연동 상태(API 명세 29장). */
export type ProjectConnections = {
  github: { app: boolean; account: string | null; status: string | null; allowed: number; linked: number };
  jira: { site: string | null; keys: string[]; source: "settings" | "env" | null };
  me: { member: boolean; jira: boolean; github: string | null };
};
/** 막힌 단계. by 는 풀 수 있는 사람: 관리자(운영 설정), 관리자(이 탭의 Jira 키), 프로젝트 담당자, 본인. */
export type Blocked = { text: string; by: "settings" | "keys" | "owner" | "me" };

/** GitHub 를 쓰는 데 처음 막힌 단계. 앞 단계가 풀려야 뒤 단계를 할 수 있어 하나만 알린다. */
export function githubBlocked({ github, me }: ProjectConnections): Blocked | null {
  if (!github.app) return { text: "조직의 GitHub App이 아직 설정되지 않았습니다.", by: "settings" };
  if (!github.account) return { text: "저장소가 있는 GitHub 조직에 App이 설치되지 않았습니다.", by: "settings" };
  if (github.status !== "active") return { text: "GitHub에서 App 설치가 중지됐습니다.", by: "settings" };
  if (!github.allowed) return { text: "사용을 허용한 저장소가 없습니다.", by: "settings" };
  if (!github.linked) return { text: "이 프로젝트에 연결한 저장소가 없습니다.", by: "owner" };
  if (!me.github) return { text: "내 GitHub 계정 이름이 없어 내 업무에 이슈가 모이지 않습니다.", by: "me" };
  return null;
}

export function jiraBlocked({ jira, me }: ProjectConnections): Blocked | null {
  if (!jira.site) return { text: "조직의 Jira가 아직 연결되지 않았습니다.", by: "settings" };
  if (!jira.keys.length) return { text: "이 프로젝트에서 쓸 Jira 키를 고르지 않았습니다.", by: "keys" };
  if (!me.jira) return { text: "내 Jira 계정이 연결되지 않아 이슈를 볼 수 없습니다.", by: "me" };
  return null;
}
