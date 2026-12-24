/**
 * Jira Cloud 호출. 서버(작업 원본 조회·게시)와 CLI가 함께 쓴다. 이 폴더의 다른 파일을 가져오지 않는다.
 */
type Credentials = { JIRA_URL?: string; JIRA_EMAIL?: string; JIRA_TOKEN?: string };
type Issue = { key: string; fields: { summary: string } };

export type JiraIssue = {
  key: string; url: string; title: string; type: string | null;
  status: string; category: "new" | "indeterminate" | "done"; assignee: string | null; assigneeId: string | null;
};
type RawIssue = { key: string; fields: { summary: string; issuetype?: { name: string } | null; assignee?: { accountId?: string; displayName: string } | null;
  status: { name: string; statusCategory: { key: string } } } };
/** Jira 문서 형식(ADF)에서 글만 남긴다. 그림·첨부는 자리만 표시한다. */
type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] };
export function plainText(node: Node | null | undefined): string {
  if (!node) return "";
  const { type, attrs } = node;
  if (type === "text") return node.text ?? "";
  if (type === "hardBreak") return "\n";
  if (type === "media" || type === "mediaInline") return "[첨부]";
  if (type === "mention" || type === "emoji" || type === "status") return String(attrs?.text ?? "");
  if (type === "inlineCard" || type === "blockCard") return String(attrs?.url ?? "");
  const parts = (node.content ?? []).map(plainText);
  if (type === "paragraph" || type === "heading" || type === "codeBlock") return parts.join("") + "\n";
  if (type === "listItem" || type === "taskItem") return "- " + parts.join("").trim() + "\n";
  if (type === "tableRow") return parts.map((part) => part.trim().replace(/\s*\n\s*/g, " ")).join(" | ") + "\n";
  return parts.join("") + (type === "mediaSingle" || type === "mediaGroup" ? "\n" : "");
}
const DETAIL = ["summary", "status", "assignee", "issuetype"];

/** Jira가 응답한 실패. status가 4xx면 요청이 반영되지 않은 것이 확실하다. */
export class JiraError extends Error {
  constructor(readonly status: number) {
    super("Jira 요청 실패 HTTP " + status);
  }
}

export function jiraClient({ JIRA_URL, JIRA_EMAIL, JIRA_TOKEN }: Credentials | NodeJS.ProcessEnv) {
  if (!JIRA_URL || !JIRA_EMAIL || !JIRA_TOKEN) throw Error("JIRA_URL, JIRA_EMAIL, JIRA_TOKEN이 필요합니다.");
  const site = new URL(JIRA_URL);
  if (site.protocol !== "https:" || site.username || site.password || site.pathname !== "/" || site.search || site.hash) {
    throw Error("JIRA_URL에 Jira 사이트의 HTTPS 주소를 입력하세요.");
  }
  const auth = Buffer.from(JIRA_EMAIL + ":" + JIRA_TOKEN).toString("base64");
  async function request<T>(path: string, data?: unknown): Promise<T> {
    const response = await fetch(site.origin + "/rest/api/3/" + path, {
      method: data ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { authorization: "Basic " + auth, "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.ok) throw new JiraError(response.status);
    return await response.json() as T;
  }
  const source = (issue: Issue) => ({ url: site.origin + "/browse/" + issue.key, title: issue.fields.summary.slice(0, 500) });
  const detail = ({ key, fields }: RawIssue): JiraIssue => {
    const category = fields.status.statusCategory.key;
    return { ...source({ key, fields }), key, type: fields.issuetype?.name ?? null, status: fields.status.name,
      category: category === "done" || category === "indeterminate" ? category : "new", assignee: fields.assignee?.displayName ?? null, assigneeId: fields.assignee?.accountId ?? null };
  };
  function keyOf(url: string) {
    const key = url.match(/\/browse\/([A-Z][A-Z0-9_]*-[1-9]\d*)$/)?.[1];
    if (!key || url !== site.origin + "/browse/" + key) throw Error("등록한 Jira 사이트의 이슈 주소가 필요합니다.");
    return key;
  }
  return {
    keyOf,
    /** 이 토큰의 계정 이름. 연결 확인에 쓴다. */
    async myself() {
      return (await request<{ displayName: string }>("myself")).displayName;
    },
    async account() {
      const { accountId, displayName } = await request<{ accountId: string; displayName: string }>("myself");
      return { id: accountId, name: displayName };
    },
    /** 이 계정이 볼 수 있는 프로젝트. 최대 1,000개. */
    async projects() {
      const items: { key: string; name: string }[] = [];
      for (let page = 0; page < 20; page++) {
        const result = await request<{ values: { key: string; name: string }[]; isLast?: boolean }>(
          "project/search?orderBy=key&maxResults=50&startAt=" + items.length);
        items.push(...result.values.map(({ key, name }) => ({ key, name })));
        if (result.isLast !== false || !result.values.length) break;
      }
      return items;
    },
    async search(jql: string, limit = Infinity) {
      const results = [];
      let cursor: string | undefined;
      do {
        const query = new URLSearchParams({ jql, fields: "summary", maxResults: "100" });
        if (cursor) query.set("nextPageToken", cursor);
        const page = await request<{ issues: Issue[]; nextPageToken?: string }>("search/jql?" + query);
        results.push(...page.issues.map(source));
        cursor = page.nextPageToken;
      } while (cursor && results.length < limit);
      return results.slice(0, limit);
    },
    /** 상태와 담당자까지 한 장(50건) 읽는다. */
    async page(jql: string, cursor?: string) {
      const query = new URLSearchParams({ jql, fields: DETAIL.join(","), maxResults: "50" });
      if (cursor) query.set("nextPageToken", cursor);
      const result = await request<{ issues: RawIssue[]; nextPageToken?: string }>("search/jql?" + query);
      return { items: result.issues.map(detail), nextCursor: result.nextPageToken ?? null };
    },
    /** 번호로 여러 건을 읽는다(100건까지). 없거나 볼 수 없는 이슈는 빠진다. */
    async many(keys: string[]) {
      if (!keys.length) return [];
      return (await request<{ issues: RawIssue[] }>("issue/bulkfetch", { issueIdsOrKeys: keys, fields: DETAIL })).issues.map(detail);
    },
    /** 번호로 여러 건을 설명까지 읽는다. */
    async describe(keys: string[]) {
      if (!keys.length) return [];
      const { issues } = await request<{ issues: (RawIssue & { fields: { description?: Node | null } })[] }>("issue/bulkfetch", { issueIdsOrKeys: keys, fields: [...DETAIL, "description"] });
      return issues.map((issue) => ({ ...detail(issue), description: plainText(issue.fields.description).trim() }));
    },
    async assignees(projectKeys: string[]) {
      const query = new URLSearchParams({ projectKeys: projectKeys.join(","), maxResults: "1000" });
      return (await request<{ accountId: string; displayName: string }[]>("user/assignable/multiProjectSearch?" + query))
        .map(({ accountId, displayName }) => ({ id: accountId, name: displayName }));
    },
    async get(url: string) {
      return source(await request<Issue>("issue/" + keyOf(url) + "?fields=summary"));
    },
    async post(url: string, note: string, minutes?: number, createdAt?: string) {
      const content = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: note }] }] };
      const path = "issue/" + keyOf(url);
      const response = minutes
        ? await request<{ id: string }>(path + "/worklog?adjustEstimate=leave", {
            timeSpentSeconds: minutes * 60, started: createdAt?.replace("Z", "+0000"), comment: content,
          })
        : await request<{ id: string }>(path + "/comment", { body: content });
      return response.id;
    },
  };
}
