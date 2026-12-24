import { GitHubError, verifyWebhookSignature, type CompareStatus, type GitHub, type GitHubIssue, type GitHubPull, type GitHubReleasePull, type GitHubRepo } from "@/server/integrations/github";
import { sql } from "drizzle-orm";

export const WEBHOOK_SECRET = "test-webhook-secret-0123456789";

/**
 * 시험용 GitHub. 설치·저장소·이슈·PR을 메모리에 두고, 이슈 만들기의 실패 방식을 고를 수 있다.
 * - ok: 만든다
 * - lost: 만들고 응답을 잃는다(결과 불명)
 * - timeout: 만들지 않고 응답을 잃는다(결과 불명)
 * - reject: 422 거절
 * - temporary: 503(만들지 않음)
 */
export function fakeGitHub() {
  const installations = new Map<number, { accountLogin: string; repos: GitHubRepo[]; users: string[] }>();
  const issues = new Map<string, (GitHubIssue & { comments: string[]; isPull?: boolean })[]>();
  /** 커밋 포함 관계: `${repo}:${head}` → 포함된 커밋들. */
  const ancestry = new Map<string, Set<string>>();
  const projectItems = new Map<string, string>();
  const projectState = { mode: "ok" as "ok" | "temporary" | "reject", calls: 0 };
  const pulls = new Map<string, GitHubPull & { closes: number[] }>();
  const releaseBranches = new Map<string, string[]>();
  const releasePulls = new Map<string, GitHubReleasePull[]>();
  const state = { createMode: "ok" as "ok" | "lost" | "timeout" | "reject" | "temporary", created: 0 };
  const repoIssues = (fullName: string) => {
    if (!issues.has(fullName)) issues.set(fullName, []);
    return issues.get(fullName)!;
  };
  const find = (installationId: number, fullName: string) => {
    const installation = installations.get(installationId);
    if (!installation?.repos.some((r) => r.fullName === fullName)) throw new GitHubError("permission", "GitHub 404", 404);
  };
  const client: GitHub = {
    installUrl: (s) => `https://github.test/apps/unknot/installations/new?state=${encodeURIComponent(s)}`,
    verifyInstallation: async (code, installationId) => {
      const installation = installations.get(installationId);
      // code 는 "user:<로그인>" 형식. 그 사용자가 설치에 접근할 수 있어야 한다.
      if (!installation || !installation.users.includes(code.replace(/^user:/, ""))) return null;
      return { accountLogin: installation.accountLogin, accountType: "Organization" };
    },
    listRepositories: async (installationId) => {
      const installation = installations.get(installationId);
      if (!installation) throw new GitHubError("permission", "GitHub 404", 404);
      return installation.repos.map((r) => ({ ...r }));
    },
    createIssue: async (installationId, fullName, input) => {
      find(installationId, fullName);
      if (state.createMode === "reject") throw new GitHubError("rejected", "GitHub 422", 422);
      if (state.createMode === "temporary") throw new GitHubError("temporary", "GitHub 503", 503);
      if (state.createMode === "timeout") throw new GitHubError("unknown", "GitHub 응답 없음: TimeoutError");
      const list = repoIssues(fullName);
      const issue = { number: list.length + 1, url: `https://github.test/${fullName}/issues/${list.length + 1}`, state: "open" as "open" | "closed", stateReason: null as string | null, body: input.body as string | null, byApp: true, title: input.title, labels: [], milestone: null, assignees: [], comments: [] };
      list.push(issue);
      state.created++;
      if (state.createMode === "lost") throw new GitHubError("unknown", "GitHub 응답 없음: TimeoutError");
      return issue;
    },
    findIssuesByMarker: async (installationId, fullName, marker) => {
      find(installationId, fullName);
      return repoIssues(fullName).filter((i) => i.body?.includes(marker));
    },
    getIssue: async (installationId, fullName, number) => {
      find(installationId, fullName);
      const found = repoIssues(fullName).find((i) => i.number === number);
      return found && !found.isPull ? found : null;
    },
    comment: async (installationId, fullName, number, body) => {
      find(installationId, fullName);
      repoIssues(fullName)
        .find((i) => i.number === number)
        ?.comments.push(body);
    },
    linkedPullRequests: async (installationId, fullName, issueNumber) => {
      find(installationId, fullName);
      return [...pulls.entries()]
        .filter(([k, p]) => k.startsWith(`${fullName}#`) && p.closes.includes(issueNumber))
        .map(([, p]) => ({ number: p.number, title: p.title, url: p.url, state: p.state, draft: p.draft, mergedAt: p.mergedAt, mergeCommitSha: p.mergeCommitSha }));
    },
    closingIssues: async (installationId, fullName, prNumber) => {
      find(installationId, fullName);
      return pulls.get(`${fullName}#${prNumber}`)?.closes ?? [];
    },
    verifySignature: (raw, signature) => verifyWebhookSignature(WEBHOOK_SECRET, raw, signature),
    listIssues: async (installationId, fullName, scope) => {
      find(installationId, fullName);
      return repoIssues(fullName).filter(
        (i) => !i.isPull && i.state === "open" && (!scope.assignee || i.assignees.includes(scope.assignee)) && (!scope.label || i.labels.includes(scope.label)) && (!scope.milestone || i.milestone === scope.milestone),
      );
    },
    addProjectItem: async (installationId, projectId, fullName, issueNumber) => {
      find(installationId, fullName);
      projectState.calls++;
      if (projectState.mode === "temporary") throw new GitHubError("temporary", "GitHub 503", 503);
      if (projectState.mode === "reject") throw new GitHubError("rejected", "GitHub Project 등록 거절", 422);
      const key = `${projectId}:${fullName}#${issueNumber}`;
      if (!projectItems.has(key)) projectItems.set(key, `PVTI_${projectItems.size + 1}`);
      return projectItems.get(key)!;
    },
    compareCommits: async (installationId, fullName, base, head): Promise<CompareStatus> => {
      find(installationId, fullName);
      if (base === head) return "identical";
      return ancestry.get(`${fullName}:${head}`)?.has(base) ? "ahead" : "diverged";
    },
    existingBranches: async (installationId, fullName, names) => {
      find(installationId, fullName);
      return names.filter((name) => releaseBranches.get(fullName)?.includes(name));
    },
    listReleasePulls: async (installationId, fullName, base, cursor) => {
      find(installationId, fullName);
      const matching = (releasePulls.get(fullName) ?? []).filter((pull) => pull.baseRefName === base && pull.state !== "CLOSED");
      const start = Number(cursor ?? 0);
      return { pulls: matching.slice(start, start + 30), nextCursor: start + 30 < matching.length ? String(start + 30) : null };
    },
    getReleasePulls: async (installationId, fullName, numbers) => {
      find(installationId, fullName);
      return (releasePulls.get(fullName) ?? []).filter((pull) => numbers.includes(pull.number));
    },
  };
  return {
    client,
    state,
    installations,
    issues: repoIssues,
    projectItems,
    projectState,
    releaseBranches,
    releasePulls,
    /** head 커밋(또는 태그)이 commits 를 포함한다고 둔다. */
    contains(fullName: string, head: string, commits: string[]) {
      const key = `${fullName}:${head}`;
      ancestry.set(key, new Set([...(ancestry.get(key) ?? []), ...commits]));
    },
    /** 사람이 GitHub에서 직접 만든 이슈(앱이 만들지 않음). */
    addIssue(fullName: string, title: string, body = "") {
      const list = repoIssues(fullName);
      const issue = { number: list.length + 1, url: `https://github.test/${fullName}/issues/${list.length + 1}`, state: "open" as "open" | "closed", stateReason: null as string | null, body: body as string | null, byApp: false, title, labels: [] as string[], milestone: null as string | null, assignees: [] as string[], comments: [] as string[], isPull: false };
      list.push(issue);
      return issue;
    },
    setPull(fullName: string, pull: Omit<GitHubPull, "mergeCommitSha"> & { closes: number[]; mergeCommitSha?: string | null }) {
      pulls.set(`${fullName}#${pull.number}`, { mergeCommitSha: null, ...pull });
    },
  };
}

/**
 * 프로젝트에 저장소를 기본 저장소로 연결한다(v0.26 project_repositories). 이미 연결돼 있으면 기본으로만 바꾼다.
 * 시험 준비용이라 화면·API를 거치지 않는다.
 */
export async function linkRepo(db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }, projectPublicId: string, repositoryId: number, label?: string) {
  await db.execute(sql`
    update project_repositories set is_default = false
    where project_id = (select id from projects where public_id = ${projectPublicId}) and removed_at is null and repository_id <> ${repositoryId}`);
  await db.execute(sql`
    insert into project_repositories (organization_id, project_id, repository_id, label, is_default)
    select p.organization_id, p.id, r.id, coalesce(${label ?? null}, left(r.full_name, 30)), true
    from projects p, github_repositories r
    where p.public_id = ${projectPublicId} and r.id = ${repositoryId}
      and not exists (select 1 from project_repositories x where x.project_id = p.id and x.repository_id = r.id and x.removed_at is null)`);
  await db.execute(sql`
    update project_repositories set is_default = true
    where project_id = (select id from projects where public_id = ${projectPublicId}) and repository_id = ${repositoryId} and removed_at is null`);
}
