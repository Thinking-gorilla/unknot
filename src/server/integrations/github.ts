import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import type { Env } from "../env";

/**
 * GitHub App 연동(API 명세 14장). 서버 함수는 이 인터페이스만 쓰고, 시험은 가짜 구현을 끼운다.
 * 오류는 GitHubError 로 던지고 kind 로 이관 오류 종류(코드·상태 정의서 10.2)를 정한다.
 */
export type GitHubRepo = { repoId: number; fullName: string; isPrivate: boolean };
export type GitHubIssue = {
  number: number;
  url: string;
  state: "open" | "closed";
  stateReason: string | null;
  body: string | null;
  byApp: boolean;
  title: string;
  labels: string[];
  milestone: string | null;
  assignees: string[];
};
export type CompareStatus = "ahead" | "identical" | "behind" | "diverged";
export type GitHubPull = { number: number; title: string; url: string; state: "open" | "closed" | "merged"; draft: boolean; mergedAt: string | null; mergeCommitSha: string | null };
export type GitHubReleasePull = {
  number: number;
  title: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  mergeCommit?: { oid: string } | null;
};

/** 개인 토큰으로 연결할 때의 값(코드·상태 정의서 22.5). login 은 토큰 주인의 계정 이름. */
export type PersonalToken = { token: string; login: string };

export type GitHub = {
  /** 개인 토큰으로 연결했는지. 설치와 웹훅이 없다. */
  personal?: boolean;
  taskCode?(installationId: number, fullName: string, paths: string[]): Promise<{ sha: string; files: string[] }>;
  taskReview?(installationId: number, fullName: string, number: number): Promise<import("@/lib/task-work").ReviewSnapshot>;
  installUrl(state: string): string;
  /** 설치 복귀의 code 로 사용자 인증을 하고, 그 사용자가 이 설치에 접근할 수 있는지 확인한다. */
  verifyInstallation(code: string, installationId: number): Promise<{ accountLogin: string; accountType: "Organization" | "User" } | null>;
  listRepositories(installationId: number): Promise<GitHubRepo[]>;
  createIssue(installationId: number, fullName: string, input: { title: string; body: string }): Promise<GitHubIssue>;
  /** 이 앱이 만든 이슈 가운데 본문에 식별표가 있는 것. */
  findIssuesByMarker(installationId: number, fullName: string, marker: string): Promise<GitHubIssue[]>;
  getIssue(installationId: number, fullName: string, number: number): Promise<GitHubIssue | null>;
  comment(installationId: number, fullName: string, number: number, body: string): Promise<string | void>;
  /** GitHub가 이 이슈를 닫는다고 확인한 PR(연결된 PR). */
  linkedPullRequests(installationId: number, fullName: string, issueNumber: number): Promise<GitHubPull[]>;
  /** 이 PR이 닫는 이슈 번호(같은 저장소). */
  closingIssues(installationId: number, fullName: string, prNumber: number): Promise<number[]>;
  verifySignature(raw: Uint8Array, signature: string | null): boolean;
  /** 범위(라벨 또는 마일스톤 제목) 안의 열린 이슈. PR은 뺀다. */
  listIssues(installationId: number, fullName: string, scope: { label?: string; milestone?: string; assignee?: string; limit?: number }): Promise<GitHubIssue[]>;
  /** GitHub Project(v2)에 이슈를 등록하고 항목 ID를 준다. 이미 있으면 그 항목 ID. */
  addProjectItem(installationId: number, projectId: string, fullName: string, issueNumber: number): Promise<string>;
  /** base 가 head 에 포함되는지: ahead·identical 이면 포함. */
  compareCommits(installationId: number, fullName: string, base: string, head: string): Promise<CompareStatus>;
  existingBranches(installationId: number, fullName: string, names: string[]): Promise<string[]>;
  listReleasePulls(installationId: number, fullName: string, base: string, cursor: string | null): Promise<{ pulls: GitHubReleasePull[]; nextCursor: string | null }>;
  getReleasePulls(installationId: number, fullName: string, numbers: number[]): Promise<GitHubReleasePull[]>;
};

export class GitHubError extends Error {
  constructor(
    readonly kind: "config" | "permission" | "temporary" | "rejected" | "unknown",
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function isGitHubConfigured(env: Env) {
  return !!(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_WEBHOOK_SECRET);
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

/** 서명 비교. 원본 바이트로 계산한다(API·연동 명세 §4 실패와 복구). */
export function verifyWebhookSignature(secret: string, raw: Uint8Array, signature: string | null) {
  if (!signature?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function signAppJwt(appId: string, key: string) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64url(signature)}`;
}

/** App ID와 개인 키가 맞는지 확인하고 이름·권한·이벤트를 읽는다(API 명세 26장). */
export async function inspectApp(env: Env) {
  const api = env.GITHUB_API_URL.replace(/\/+$/, "");
  const response = await fetch(`${api}/app`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "unknot",
      authorization: `Bearer ${signAppJwt(env.GITHUB_APP_ID!, env.GITHUB_APP_PRIVATE_KEY!.replace(/\\n/g, "\n"))}`,
    },
  });
  if (!response.ok) throw new GitHubError("permission", `GitHub ${response.status}`, response.status);
  const raw = (await response.json()) as { slug?: string; client_id?: string; permissions?: Record<string, string>; events?: string[] };
  if (!raw.slug) throw new GitHubError("unknown", "GitHub App 이름을 읽지 못했습니다.");
  return { slug: raw.slug, clientId: raw.client_id ?? null, permissions: raw.permissions ?? {}, events: raw.events ?? [] };
}

/** 개인 토큰의 주인, 만료 시각, 빠진 권한을 읽는다. 세부 권한 토큰의 권한은 GitHub가 알려 주지 않는다. */
export async function inspectToken(env: Env, token: string) {
  const response = await fetch(`${env.GITHUB_API_URL.replace(/\/+$/, "")}/user`, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "unknot", authorization: `token ${token}` },
  });
  if (!response.ok) throw new GitHubError("permission", `GitHub ${response.status}`, response.status);
  const raw = (await response.json()) as { id?: number; login?: string };
  if (!raw.login || !Number.isSafeInteger(raw.id) || raw.id! <= 0) throw new GitHubError("unknown", "GitHub 계정을 읽지 못했습니다.");
  const expires = Date.parse(response.headers.get("github-authentication-token-expiration") ?? "");
  // 이 머리글은 classic 토큰에만 값이 있다.
  const scopes = response.headers.get("x-oauth-scopes")?.split(",").map((scope) => scope.trim());
  return {
    userId: raw.id!, login: raw.login, expiresAt: Number.isNaN(expires) ? null : new Date(expires).toISOString(),
    missing: token.startsWith("ghp_") && !scopes?.includes("repo") ? ["repo"] : [],
  };
}

export function createGitHub(env: Env, doFetch: typeof fetch = fetch, personal?: PersonalToken): GitHub | null {
  if (!personal && !isGitHubConfigured(env)) return null;
  const api = env.GITHUB_API_URL.replace(/\/+$/, "");
  const key = (env.GITHUB_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
  const tokens = new Map<number, { token: string; expiresAt: number }>();

  const appJwt = () => signAppJwt(env.GITHUB_APP_ID!, key);

  async function request(path: string, init: RequestInit & { auth: string }) {
    let response: Response;
    try {
      response = await doFetch(`${api}${path}`, {
        ...init,
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "unknot",
          authorization: init.auth,
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
      });
    } catch (error) {
      // 보낸 뒤 응답을 못 받았을 수 있다: 결과 불명.
      throw new GitHubError("unknown", `GitHub 응답 없음: ${(error as Error).name}`);
    }
    if (response.ok) return response.status === 204 ? null : response.json();
    const status = response.status;
    // 429·503 은 처리하지 않았다고 볼 수 있다. 다른 5xx 는 만들었는지 알 수 없다(결과 불명).
    const kind =
      status === 401 || status === 403 || status === 404
        ? "permission"
        : status === 429 || status === 503
          ? "temporary"
          : status >= 500
            ? "unknown"
            : "rejected";
    throw new GitHubError(kind, `GitHub ${status}`, status);
  }

  async function installationToken(installationId: number) {
    const cached = tokens.get(installationId);
    if (cached && cached.expiresAt - Date.now() > 60_000) return cached.token;
    const result = (await request(`/app/installations/${installationId}/access_tokens`, { method: "POST", auth: `Bearer ${appJwt()}` })) as { token: string; expires_at: string };
    tokens.set(installationId, { token: result.token, expiresAt: Date.parse(result.expires_at) });
    return result.token;
  }
  const as = async (installationId: number) => `token ${personal?.token ?? (await installationToken(installationId))}`;
  const releasePullFields = "number title state baseRefName headRefName headRefOid isCrossRepository mergeCommit { oid }";

  async function releaseQuery<T>(installationId: number, fullName: string, query: string, variables: Record<string, unknown>, allowMissingPulls = false) {
    const [owner, name] = fullName.split("/");
    const result = (await request("/graphql", {
      method: "POST",
      auth: await as(installationId),
      body: JSON.stringify({ query, variables: { ...variables, owner, name } }),
    })) as { data?: { repository?: T }; errors?: { type?: string; path?: string[] }[] };
    const failed = result.errors?.some((error) =>
      !allowMissingPulls || error.type !== "NOT_FOUND" || error.path?.length !== 2 || error.path[0] !== "repository" || !/^pr\d+$/.test(error.path[1]),
    );
    if (failed || !result.data?.repository) throw new GitHubError("unknown", "GitHub 저장소 브랜치·PR 쿼리 실패");
    return result.data.repository;
  }

  type RawIssue = {
    number: number;
    html_url: string;
    state: "open" | "closed";
    state_reason: string | null;
    body: string | null;
    title?: string;
    labels?: ({ name?: string } | string)[];
    milestone?: { title: string } | null;
    assignees?: { login: string }[] | null;
    node_id?: string;
    performed_via_github_app?: { slug: string } | null;
    user?: { login: string } | null;
    pull_request?: unknown;
  };
  const issueOf = (raw: RawIssue): GitHubIssue => ({
    number: raw.number,
    url: raw.html_url,
    state: raw.state,
    stateReason: raw.state_reason,
    body: raw.body,
    // 개인 토큰이면 주인이 직접 쓴 이슈와 작성자가 같다. 식별표까지 있어야 unknot이 만든 것이다.
    byApp: personal
      ? raw.user?.login.toLowerCase() === personal.login.toLowerCase() && /<!-- unknot:(transfer|task):/.test(raw.body ?? "")
      : raw.performed_via_github_app?.slug === env.GITHUB_APP_SLUG,
    title: raw.title ?? "",
    labels: (raw.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
    milestone: raw.milestone?.title ?? null,
    assignees: (raw.assignees ?? []).map((a) => a.login.toLowerCase()),
  });
  type RawPull = { number: number; title: string; html_url: string; state: "open" | "closed"; draft?: boolean; merged_at: string | null; merge_commit_sha?: string | null };
  const pullOf = (raw: RawPull): GitHubPull => ({
    number: raw.number,
    title: raw.title,
    url: raw.html_url,
    state: raw.merged_at ? "merged" : raw.state,
    draft: !!raw.draft,
    mergedAt: raw.merged_at,
    mergeCommitSha: raw.merged_at && raw.merge_commit_sha ? raw.merge_commit_sha : null,
  });

  /** 개인 토큰은 Checks API를 쓸 수 없다. Actions 실행과 커밋 상태로 판단한다(코드·상태 정의서 22.5). */
  async function commitChecksOk(installationId: number, fullName: string, sha: string) {
    const auth = await as(installationId);
    type Run = { workflow_id: number; event: string; status: string; conclusion: string | null };
    const [{ workflow_runs: runs, total_count: total }, status] = (await Promise.all([
      request(`/repos/${fullName}/actions/runs?head_sha=${sha}&per_page=100`, { auth }),
      request(`/repos/${fullName}/commits/${sha}/status`, { auth }),
    ])) as [{ workflow_runs: Run[]; total_count: number }, { state: string; total_count: number }];
    // 최근 것부터 온다. 같은 워크플로를 다시 돌렸으면 마지막 결과만 본다.
    const latest = new Map<string, Run>();
    for (const run of runs) if (!latest.has(`${run.workflow_id}:${run.event}`)) latest.set(`${run.workflow_id}:${run.event}`, run);
    return total <= runs.length
      && [...latest.values()].every((run) => run.status === "completed" && ["success", "neutral", "skipped"].includes(run.conclusion ?? ""))
      && (!status.total_count || status.state === "success");
  }

  return {
    personal: !!personal,
    installUrl: (state) => `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new?state=${encodeURIComponent(state)}`,
    async existingBranches(installationId, fullName, names) {
      const args = names.map((_, i) => `$ref${i}:String!`).join(",");
      const fields = names.map((_, i) => `ref${i}:ref(qualifiedName:$ref${i}) { name }`).join(" ");
      const variables = Object.fromEntries(names.map((name, i) => [`ref${i}`, `refs/heads/${name}`]));
      const repo = await releaseQuery<Record<string, { name: string } | null>>(
        installationId, fullName, `query($owner:String!,$name:String!,${args}){repository(owner:$owner,name:$name){${fields}}}`, variables,
      );
      return names.filter((_, i) => repo[`ref${i}`] != null);
    },
    async listReleasePulls(installationId, fullName, base, cursor) {
      const query = `query($owner:String!,$name:String!,$base:String!,$cursor:String){
        repository(owner:$owner,name:$name){
          pullRequests(first:30,after:$cursor,baseRefName:$base,states:[OPEN,MERGED],orderBy:{field:CREATED_AT,direction:DESC}){
            nodes{${releasePullFields}} pageInfo{hasNextPage endCursor}
          }
        }
      }`;
      const { pullRequests } = await releaseQuery<{ pullRequests: {
        nodes: (GitHubReleasePull | null)[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      } }>(installationId, fullName, query, { base, cursor });
      return { pulls: pullRequests.nodes.filter((pull) => pull !== null), nextCursor: pullRequests.pageInfo.hasNextPage ? pullRequests.pageInfo.endCursor : null };
    },
    async getReleasePulls(installationId, fullName, numbers) {
      if (!numbers.length) return [];
      const args = numbers.map((_, i) => `$number${i}:Int!`).join(",");
      const fields = numbers.map((_, i) => `pr${i}:pullRequest(number:$number${i}){${releasePullFields}}`).join(" ");
      const variables = Object.fromEntries(numbers.map((number, i) => [`number${i}`, number]));
      const repo = await releaseQuery<Record<string, GitHubReleasePull | null>>(
        installationId, fullName, `query($owner:String!,$name:String!,${args}){repository(owner:$owner,name:$name){${fields}}}`, variables, true,
      );
      return Object.values(repo).filter((pull) => pull !== null);
    },
    async verifyInstallation(code, installationId) {
      if (personal) return null;
      const exchanged = await doFetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code }),
      });
      const { access_token: userToken } = (await exchanged.json()) as { access_token?: string };
      if (!userToken) return null;
      const list = (await request(`/user/installations?per_page=100`, { auth: `Bearer ${userToken}` })) as { installations: { id: number; account: { login: string; type: string } }[] };
      const found = list.installations.find((item) => item.id === installationId);
      return found ? { accountLogin: found.account.login, accountType: found.account.type === "User" ? "User" : "Organization" } : null;
    },
    async listRepositories(installationId) {
      const repos: GitHubRepo[] = [];
      for (let page = 1; page <= 20; page++) {
        type Page = { id: number; full_name: string; private: boolean }[];
        const result = (await request(`${personal ? "/user/repos" : "/installation/repositories"}?per_page=100&page=${page}`, { auth: await as(installationId) })) as Page | { repositories: Page };
        const list = Array.isArray(result) ? result : result.repositories;
        repos.push(...list.map((r) => ({ repoId: r.id, fullName: r.full_name, isPrivate: r.private })));
        if (list.length < 100) break;
      }
      return repos;
    },
    async createIssue(installationId, fullName, input) {
      return issueOf((await request(`/repos/${fullName}/issues`, { method: "POST", auth: await as(installationId), body: JSON.stringify(input) })) as RawIssue);
    },
    async findIssuesByMarker(installationId, fullName, marker) {
      const q = encodeURIComponent(`repo:${fullName} is:issue in:body "${marker}"`);
      const result = (await request(`/search/issues?q=${q}&per_page=20`, { auth: await as(installationId) })) as { items: RawIssue[] };
      return result.items.filter((item) => !item.pull_request && item.body?.includes(marker)).map(issueOf);
    },
    async getIssue(installationId, fullName, number) {
      try {
        const raw = (await request(`/repos/${fullName}/issues/${number}`, { auth: await as(installationId) })) as RawIssue;
        return raw.pull_request ? null : issueOf(raw);
      } catch (error) {
        if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null;
        throw error;
      }
    },
    async comment(installationId, fullName, number, body) {
      const result = await request(`/repos/${fullName}/issues/${number}/comments`, { method: "POST", auth: await as(installationId), body: JSON.stringify({ body }) }) as { id: number };
      return String(result.id);
    },
    async taskCode(installationId, fullName, paths) {
      const ref = await releaseQuery<{ defaultBranchRef: { target: { oid: string } } }>(installationId, fullName,
        "query($owner:String!, $name:String!) { repository(owner:$owner,name:$name) { defaultBranchRef { target { oid } } } }", {});
      const sha = ref.defaultBranchRef.target.oid;
      const files = await Promise.all(paths.map(async (path) => {
        const { object } = await releaseQuery<{ object: { text: string | null; isTruncated: boolean } }>(installationId, fullName,
          "query($owner:String!, $name:String!, $expression:String!) { repository(owner:$owner,name:$name) { object(expression:$expression) { ... on Blob { text isTruncated } } } }",
          { expression: sha + ":" + path });
        if (!object?.text || object.isTruncated || object.text.length > 50000) throw new GitHubError("rejected", "파일 크기 또는 형식 오류");
        return object.text;
      }));
      return { sha, files };
    },
    async taskReview(installationId, fullName, number) {
      type Review = { author: { login: string } | null; state: string; body: string; commit: { oid: string } | null };
      type Pull = {
        headRefOid: string; baseRefOid: string; headRefName: string; isCrossRepository: boolean;
        merged: boolean; closed: boolean; reviewDecision: string | null;
        latestOpinionatedReviews: { nodes: Review[]; pageInfo: { hasNextPage: boolean } };
        reviews: { nodes: (Review & { comments: { nodes: { path: string; line: number | null; body: string }[] } })[] };
        commits?: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
      };
      const query = `query($owner:String!, $name:String!, $number:Int!) {
        repository(owner:$owner, name:$name) {
          pullRequest(number:$number) {
            headRefOid baseRefOid headRefName isCrossRepository merged closed reviewDecision
            latestOpinionatedReviews(first:100) {
              nodes { state author { login } commit { oid } }
              pageInfo { hasNextPage }
            }
            reviews(last:30) { nodes { author { login } state body comments(first:10) { nodes { path line body } } } }
            ${personal ? "" : "commits(last:1) { nodes { commit { statusCheckRollup { state } } } }"}
          }
        }
      }`;
      const { pullRequest: pull } = await releaseQuery<{ pullRequest: Pull }>(installationId, fullName, query, { number });
      if (!pull) throw new GitHubError("unknown", "PR을 찾을 수 없습니다.");
      const latest = pull.latestOpinionatedReviews;
      const approved = latest.nodes.some((r) => r.state === "APPROVED" && r.commit?.oid === pull.headRefOid)
        && !latest.nodes.some((r) => r.state === "CHANGES_REQUESTED") && !latest.pageInfo.hasNextPage
        && (!pull.reviewDecision || pull.reviewDecision === "APPROVED");
      const checks = pull.commits?.nodes[0]?.commit.statusCheckRollup;
      return {
        sha: pull.headRefOid, base: pull.baseRefOid, merged: pull.merged, closed: pull.closed, approved,
        checksOk: personal ? await commitChecksOk(installationId, fullName, pull.headRefOid) : !checks || checks.state === "SUCCESS",
        branch: pull.headRefName, fork: pull.isCrossRepository,
        reviews: pull.reviews.nodes.map((r) => ({
          author: r.author?.login ?? "—", state: r.state,
          body: [r.body, ...r.comments.nodes.map((c) => c.path + (c.line ? ":" + c.line : "") + " " + c.body)]
            .filter(Boolean).join("\n").slice(0, 3000),
        })),
      };
    },
    async linkedPullRequests(installationId, fullName, issueNumber) {
      const [owner, name] = fullName.split("/");
      const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){timelineItems(first:50,itemTypes:[CONNECTED_EVENT,CROSS_REFERENCED_EVENT]){nodes{__typename ... on ConnectedEvent{subject{... on PullRequest{number}}} ... on CrossReferencedEvent{willCloseTarget source{... on PullRequest{number}}}}}}}}`;
      const result = (await request(`/graphql`, { method: "POST", auth: await as(installationId), body: JSON.stringify({ query, variables: { owner, name, number: issueNumber } }) })) as {
        data?: { repository?: { issue?: { timelineItems: { nodes: { __typename: string; subject?: { number?: number }; willCloseTarget?: boolean; source?: { number?: number } }[] } } } };
      };
      const numbers = new Set<number>();
      for (const node of result.data?.repository?.issue?.timelineItems.nodes ?? []) {
        if (node.__typename === "ConnectedEvent" && node.subject?.number) numbers.add(node.subject.number);
        if (node.__typename === "CrossReferencedEvent" && node.willCloseTarget && node.source?.number) numbers.add(node.source.number);
      }
      const pulls: GitHubPull[] = [];
      for (const number of numbers) pulls.push(pullOf((await request(`/repos/${fullName}/pulls/${number}`, { auth: await as(installationId) })) as RawPull));
      return pulls;
    },
    async closingIssues(installationId, fullName, prNumber) {
      const [owner, name] = fullName.split("/");
      const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){closingIssuesReferences(first:50){nodes{number repository{nameWithOwner}}}}}}`;
      const result = (await request(`/graphql`, { method: "POST", auth: await as(installationId), body: JSON.stringify({ query, variables: { owner, name, number: prNumber } }) })) as {
        data?: { repository?: { pullRequest?: { closingIssuesReferences: { nodes: { number: number; repository: { nameWithOwner: string } }[] } } } };
      };
      return (result.data?.repository?.pullRequest?.closingIssuesReferences.nodes ?? []).filter((n) => n.repository.nameWithOwner.toLowerCase() === fullName.toLowerCase()).map((n) => n.number);
    },
    verifySignature: (raw, signature) => !personal && verifyWebhookSignature(env.GITHUB_WEBHOOK_SECRET!, raw, signature),
    async listIssues(installationId, fullName, scope) {
      const auth = await as(installationId);
      const params = new URLSearchParams({ state: "open", per_page: String(scope.limit ?? 100) });
      if (scope.label) params.set("labels", scope.label);
      if (scope.assignee) params.set("assignee", scope.assignee);
      if (scope.milestone) {
        const milestones = (await request(`/repos/${fullName}/milestones?state=open&per_page=100`, { auth })) as { number: number; title: string }[];
        const found = milestones.find((m) => m.title === scope.milestone);
        if (!found) return [];
        params.set("milestone", String(found.number));
      }
      const out: GitHubIssue[] = [];
      for (let page = 1; page <= 10; page++) {
        params.set("page", String(page));
        const list = (await request(`/repos/${fullName}/issues?${params}`, { auth })) as RawIssue[];
        out.push(...list.filter((i) => !i.pull_request).map(issueOf));
        if (scope.limit || list.length < 100) break;
      }
      return out;
    },
    async addProjectItem(installationId, projectId, fullName, issueNumber) {
      const auth = await as(installationId);
      const issue = (await request(`/repos/${fullName}/issues/${issueNumber}`, { auth })) as RawIssue;
      const query = `mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}`;
      const result = (await request(`/graphql`, { method: "POST", auth, body: JSON.stringify({ query, variables: { project: projectId, content: issue.node_id } }) })) as {
        data?: { addProjectV2ItemById?: { item?: { id: string } } };
        errors?: { message: string }[];
      };
      const itemId = result.data?.addProjectV2ItemById?.item?.id;
      if (!itemId) throw new GitHubError("rejected", `GitHub Project 등록 거절: ${result.errors?.[0]?.message ?? "응답 없음"}`.slice(0, 300));
      return itemId;
    },
    async compareCommits(installationId, fullName, base, head) {
      const result = (await request(`/repos/${fullName}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`, { auth: await as(installationId) })) as { status: CompareStatus };
      return result.status;
    },
  };
}
