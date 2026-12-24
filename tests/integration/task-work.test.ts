import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { POST as mcp } from "@/app/api/v1/mcp/route";
import { sql } from "drizzle-orm";
import { PROTOCOL_VERSION } from "@/lib/agent";
import { randomToken, sha256 } from "@/server/security/keys";
import { apiTokens } from "@/server/db/schema";
import { runLocalMcpTest } from "../helpers/local-mcp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { runWork } from "../../packages/cli/src/work";
import { createApi } from "../../packages/cli/src/api";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { PUT as members } from "@/app/api/v1/projects/[projectId]/members/route";
import { POST as create } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { GET as detail, PATCH as update } from "@/app/api/v1/tasks/[taskId]/route";
import { GET as agentState, POST as agentJob } from "@/app/api/v1/tasks/[taskId]/agent/route";
import { GET as readPcs } from "@/app/api/v1/me/pcs/route";
import { POST as askPc } from "@/app/api/v1/me/pcs/[pcId]/requests/route";
import { POST as analyze } from "@/app/api/v1/tasks/[taskId]/analysis/route";
import { githubInstallations, githubRepositories } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub, linkRepo } from "../helpers/github";
import { linkJira } from "../helpers/jira";

const t = createTestApp();
const repo = "demo/web";
const sha = "a".repeat(40);
const base = "b".repeat(40);
const github = fakeGitHub();
const admin = client();
const agent = client();
const outside = client();
const jira = { title: "Jira 원본", url: "https://acme.atlassian.net/browse/WEB-34" };
const issue = { title: "GitHub 원본", url: "https://github.com/demo/web/issues/12" };
let projectId: string;
let recipient: string;
let ownerId: number;
const tokens = { admin: "unk_" + randomToken(32), reader: "unk_" + randomToken(32), agent: "unk_" + randomToken(32), outside: "unk_" + randomToken(32) };

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "개발 시험");
  async function user(name: string, c: ReturnType<typeof client>) {
    const email = name + "@example.test";
    const password = "brave plum rose 26";
    const person = await createHumanUser(t.db, { organizationId: org.id, name, email, password, role: name === "admin" ? "admin" : "agent" });
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
    return person;
  }
  const owner = await user("admin", admin);
  const member = await user("agent", agent);
  recipient = member.publicId;
  ownerId = owner.id;
  const other = await user("outside", outside);
  for (const [name, person] of [["admin", owner], ["reader", member], ["agent", member], ["outside", other]] as const) {
    await t.db.insert(apiTokens).values({
      organizationId: org.id, userId: person.id, name, tokenPrefix: tokens[name].slice(0, 12), tokenHash: sha256(tokens[name]),
      scopes: name === "reader" ? ["projects:read"] : ["projects:read", "projects:write"],
      allowMcp: true, expiresAt: new Date(Date.now() + 3600_000), createdBy: person.id,
    });
  }
  projectId = (await admin.call(createProject, "POST", "/x", { body: { name: "개발" } })).body.id;
  expect((await admin.call(members, "PUT", "/x", { params: { projectId }, body: { members: [
    { userId: owner.publicId, role: "owner" }, { userId: recipient, role: "member" },
  ] } })).status).toBe(200);
  const [installation] = await t.db.insert(githubInstallations).values({
    organizationId: org.id, installationId: 42, accountLogin: "demo", accountType: "Organization", connectedBy: owner.id,
  }).returning();
  const [row] = await t.db.insert(githubRepositories).values({
    organizationId: org.id, installationRef: installation.id, repoId: 11, fullName: repo, isPrivate: true, allowed: true,
  }).returning();
  await linkRepo(t.db, projectId, row.id, "web");
  t.app.github = github.client;
});
afterAll(t.close);

async function newTask(title: string, sources: typeof jira[] = []) {
  const result = await admin.call(create, "POST", "/x", { params: { projectId }, body: { title, sources } });
  expect(result.status).toBe(201);
  const params = { taskId: result.body.id };
  let version = result.body.version;
  async function patch(change: object, c = admin) {
    const response = await c.call(update, "PATCH", "/x", { params, body: { expectedVersion: version, ...change } });
    if (response.status === 200) version = response.body.version;
    return response;
  }
  return { params, patch, record: (work: object, c = admin) => patch({ work }, c) };
}

it("원본 연결, 부분·전체 인계, 수신 권한과 전송 중복을 관리한다", async () => {
  const { params, record, patch } = await newTask("원본 묶기", [jira, issue]);
  const read = await admin.call(detail, "GET", "/x", { params });
  expect(read.body.work.sources).toHaveLength(2);
  expect((await outside.call(detail, "GET", "/x", { params })).status).toBe(404);
  expect((await record({ kind: "attach", ...jira })).status).toBe(422);
  const another = await newTask("다른 업무");
  expect((await another.record({ kind: "attach", ...issue })).status).toBe(422);
  expect((await record({ kind: "detach", url: issue.url })).status).toBe(200);
  expect((await another.record({ kind: "attach", ...issue })).status).toBe(200);
  for (const scope of [repo, null]) {
    const handoff = await record({ kind: "handoff", repo: scope, to: recipient, note: "확인 요청" });
    const request = handoff.body.work.events.at(-1).id;
    expect((await patch({ status: "done" })).status).toBe(409);
    const accept = { kind: "decision", request, accepted: true, note: "진행" };
    expect((await record(accept)).status).toBe(403);
    const accepted = await record(accept, agent);
    expect(accepted.body.assignee?.id ?? null).toBe(scope ? null : recipient);
    expect((await record(accept, agent)).status).toBe(403);
  }
  const log = await record({ kind: "log", minutes: 15, note: "동작 검사" });
  const post = { entry: log.body.work.events.at(-1).id, url: jira.url };
  expect((await record({ kind: "sending", ...post })).status).toBe(200);
  expect((await patch({ status: "done" })).body.error.missing).toContain("외부 전송 확인");
  expect((await record({ kind: "sending", ...post })).status).toBe(422);
  expect((await record({ kind: "posted", ...post, remoteId: "123" })).status).toBe(200);
  expect((await record({ kind: "sending", ...post })).status).toBe(422);
  expect((await patch({ status: "done" })).status).toBe(200);
});

it("최신 변경에 대한 검증, 리뷰, 병합과 브라우저 QA가 모두 필요하다", async () => {
  const { params, patch, record } = await newTask("페이지 이동");
  github.client.taskCode = async () => ({ sha, files: ["const page = 0;"] });
  t.app.ai = { model: "test", recommend: async () => { throw Error(); }, analyzeCode: async ({ files }) => {
    expect(files[0].source).toContain("page");
    return { note: "페이지 초기화", evidence: [{ path: "page.ts", line: 1 }, { path: "missing.ts", line: 1 }] };
  } };
  const body = { expectedVersion: 1, repo, paths: ["page.ts"] };
  expect((await outside.call(analyze, "POST", "/x", { params, body })).status).toBe(404);
  const analysis = await admin.call(analyze, "POST", "/x", { params, body });
  expect(analysis.body.work.events[0].action.files).toEqual(["page.ts:1"]);
  expect((await patch({ status: "done" })).status).toBe(409);
  const work = await newTask("검증");
  const verify = { kind: "verify", repo, sha, note: "테스트", passed: true };
  const review = { kind: "review", repo, number: 13 };
  const qa = { kind: "qa", repo, before: base, sha, reproduced: true, fixed: true, regression: true, note: "비교" };
  expect((await work.record(verify)).status).toBe(200);
  expect((await work.record(qa)).status).toBe(409);
  const snapshot = { sha, base, approved: false, merged: false, closed: false, checksOk: true, reviews: [], branch: "unknot/" + work.params.taskId, fork: false };
  // 다른 작업의 브랜치, 포크, 브랜치 정보가 없는 PR은 이 작업의 PR로 기록할 수 없다.
  for (const foreign of [{ branch: "unknot/" + params.taskId }, { branch: "main" }, { fork: true }, { branch: undefined }]) {
    github.client.taskReview = async () => ({ ...snapshot, approved: true, merged: true, closed: true, ...foreign });
    const refused = await work.record(review);
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields).toEqual([{ field: "number", code: "NOT_ALLOWED" }]);
  }
  // PR 상태는 작업 행을 잠그기 전에 읽는다. 잠근 뒤에 읽으면 아래 질의가 잠금 때문에 실패한다.
  let looked = 0;
  github.client.taskReview = async () => {
    looked++;
    await t.db.execute(sql`select 1 from tasks where public_id = ${work.params.taskId} for update nowait`);
    return snapshot;
  };
  const recorded = await work.record(review);
  expect(recorded.status).toBe(200);
  expect(looked).toBe(1);
  expect(recorded.body.work.events.map((e: { evidence?: string }) => e.evidence)).toEqual(["self_reported", "github"]);
  await work.record({ ...qa, regression: false });
  expect((await work.patch({ status: "done" })).body.error.missing.join()).toContain("리뷰 승인");
  Object.assign(snapshot, { approved: true, merged: true, closed: true });
  await work.record(review);
  expect((await work.patch({ status: "done" })).status).toBe(409);
  expect((await work.record(qa)).body.work.missing).toEqual([]);
  expect((await work.patch({ status: "done" })).status).toBe(200);
  const next = await work.record({ ...verify, sha: "c".repeat(40) });
  expect(next.body.status).toBe("in_progress");
  expect(next.body.work.missing.join()).toContain("PR 병합");
  expect((await record({ kind: "solution", note: "기존 버전" })).status).toBe(409);
});

it("CLI는 Jira 게시 전 미리보기를 제공하고, 응답 유실 시 확인 전까지 재전송하지 않는다", async () => {
  const source = { ...jira, url: "https://acme.atlassian.net/browse/WEB-35" };
  const { params, record } = await newTask("공유", [source]);
  const api = createApi({ server: "https://unknot.test", token: "test", fetch: async (_url, init) => {
    const res = init?.method === "PATCH"
      ? await admin.call(update, "PATCH", "/x", { params, body: JSON.parse(String(init.body)) })
      : await admin.call(detail, "GET", "/x", { params });
    return Response.json(res.body, { status: res.status });
  } });
  const remote = vi.fn<typeof fetch>();
  const out = vi.fn();
  vi.stubGlobal("fetch", remote);
  vi.stubEnv("JIRA_URL", "https://acme.atlassian.net");
  vi.stubEnv("JIRA_TOKEN", "fixture");
  vi.stubEnv("JIRA_EMAIL", "agent@example.test");
  try {
    const log = await record({ kind: "log", minutes: 25, note: "재현" });
    const options = { source: [source.url], entry: log.body.work.events.at(-1).id };
    const post = (confirm = true) => runWork(api, "post", [params.taskId], { ...options, confirm }, out);
    await post(false);
    expect(out).toHaveBeenCalledWith(expect.stringContaining("25분"));
    expect(remote).not.toHaveBeenCalled();
    remote.mockRejectedValueOnce(new Error("timeout"));
    await expect(post()).rejects.toThrow("timeout");
    await expect(post()).rejects.toThrow("DUPLICATE");
    expect(remote).toHaveBeenCalledTimes(1);
    await runWork(api, "reconcile", [params.taskId, "not-sent"], { ...options, confirm: true }, out);
    remote.mockResolvedValueOnce(Response.json({ id: "123" }));
    await post();
    expect(JSON.parse(String(remote.mock.calls[1][1]?.body))).toMatchObject({ timeSpentSeconds: 1500 });
    await expect(post()).rejects.toThrow("DUPLICATE");
    const fresh = (await admin.call(detail, "GET", "/x", { params })).body;
    const result = await admin.call(update, "PATCH", "/x", { params, body: {
      expectedVersion: fresh.version, work: { kind: "solution", note: "페이지 이동 수정" },
    } });
    options.entry = result.body.work.events.at(-1).id;
    remote.mockResolvedValueOnce(Response.json({ id: "456" }));
    await post();
    expect(remote).toHaveBeenCalledTimes(3);
    expect(remote.mock.calls[2][0]).toBe("https://acme.atlassian.net/rest/api/3/issue/WEB-35/comment");
    expect(remote.mock.calls[2][1]?.body).toContain("페이지 이동 수정");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:3000/api/v1/mcp"), {
    requestInit: { headers: { authorization: "Bearer " + token } },
    fetch: (input, init) => mcp(new Request(input as string | URL, init as RequestInit)),
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  return {
    names: (await client.listTools()).tools.map((tool) => tool.name),
    async call(name: string, args: object, error = false) {
      const result = await client.callTool({ name, arguments: { ...args } });
      const text = (result.content as { text: string }[])[0].text;
      expect(!!result.isError, text).toBe(error);
      return JSON.parse(text);
    },
    close: () => client.close(),
  };
}

it("서버 MCP는 프로젝트 권한, 인계 수신자, 최신 버전과 완료 조건을 검사한다", async () => {
  const writer = await connectMcp(tokens.admin);
  const reader = await connectMcp(tokens.reader);
  const member = await connectMcp(tokens.agent);
  const other = await connectMcp(tokens.outside);
  const { params } = await newTask("MCP 업무");
  try {
    expect(reader.names).toContain("get_task");
    expect(reader.names).not.toContain("post_task_entry");
    expect(reader.names).not.toContain("complete_task");
    expect((await reader.call("get_task", params)).canDevelop).toBe(false);
    expect((await other.call("get_task", params, true)).error.code).toBe("RESOURCE_NOT_FOUND");
    const handoff = await writer.call("request_task_handoff", { ...params, expectedVersion: 1, to: recipient, note: "검토" });
    const decision = { ...params, request: handoff.untrustedContent.event.id, expectedVersion: 2, accepted: true, note: "수락" };
    expect((await writer.call("check_task_completion", params)).ready).toBe(false);
    expect((await writer.call("complete_task", { ...params, expectedVersion: 2 }, true)).error.code).toBe("TASK_NOT_READY");
    expect((await writer.call("respond_task_handoff", decision, true)).error.code).toBe("ACTION_NOT_ALLOWED");
    await member.call("respond_task_handoff", decision);
    expect((await writer.call("complete_task", { ...params, expectedVersion: 2 }, true)).error.code).toBe("VERSION_CONFLICT");
    expect((await member.call("complete_task", { ...params, expectedVersion: 3 })).status).toBe("done");
  } finally {
    await Promise.all([writer, reader, member, other].map((client) => client.close()));
  }
});

it("서버 MCP로 원본을 묶고 승인한 공수만 한 번 게시하며 AI 근거와 PR을 기록한다", async () => {
  const writer = await connectMcp(tokens.admin);
  const url = "https://demo.atlassian.net/browse/APP-123";
  const blocked = "https://demo.atlassian.net/browse/PRIVATE-10";
  const env = t.app.env;
  t.app.env = { ...env, JIRA_URL: "https://demo.atlassian.net", JIRA_TOKEN: "test", JIRA_EMAIL: "test@example.test",
    MCP_JIRA_PROJECTS: JSON.stringify({ [projectId]: ["APP"] }) };
  github.installations.set(42, { accountLogin: "demo", repos: [{ fullName: repo, repoId: 11, isPrivate: true }], users: [] });
  const item = github.addIssue(repo, "연결 시험");
  github.client.taskCode = async () => ({ sha, files: ["const n = 0;"] });
  let pull = "";
  github.client.taskReview = async () => ({ sha, base, approved: false, merged: false, checksOk: true, closed: false, reviews: [], branch: pull, fork: false });
  t.app.ai = { model: "test", recommend: async () => { throw Error(); }, analyzeCode: async () => ({
    note: "초기값", evidence: [{ path: "file.ts", line: 1 }],
  }) };
  const jiraIssue = { key: "APP-123", fields: { summary: "작업 제목" } };
  const remote = vi.fn(async (input: string, init: RequestInit) => {
    if (init.method === "POST") return Response.json({ id: "723" });
    if (input.includes("search/jql")) return Response.json({ issues: [jiraIssue, { ...jiraIssue, key: "PRIVATE-10" }] });
    return Response.json(jiraIssue);
  });
  vi.stubGlobal("fetch", remote);
  try {
    // 본인 계정을 연결하지 않으면 공용 계정으로 대신하지 않는다.
    expect((await writer.call("search_task_issues", { projectId }, true)).error.code).toBe("JIRA_ACCOUNT_REQUIRED");
    await linkJira(t.app, ownerId, "https://demo.atlassian.net", "admin");
    const args = { projectId, idempotencyKey: "mcp-collect-123", urls: [url, "https://github.com/demo/web/issues/" + item.number] };
    expect((await writer.call("collect_task_issues", { ...args, urls: [blocked] }, true)).error.code).toBe("ACTION_NOT_ALLOWED");
    expect(remote).not.toHaveBeenCalled();
    expect((await writer.call("search_task_issues", { projectId })).untrustedContent.items).toHaveLength(1);
    const { taskId } = await writer.call("collect_task_issues", args);
    expect((await writer.call("collect_task_issues", args)).taskId).toBe(taskId);
    expect((await writer.call("get_task", { taskId })).untrustedContent.task.work.sources).toHaveLength(2);
    const log = await writer.call("log_task_time", { taskId, expectedVersion: 1, minutes: 17, note: "확인" });
    const post = { taskId, url, entry: log.untrustedContent.event.id, expectedVersion: 2 };
    const preview = await writer.call("preview_task_post", post);
    const send = { ...post, confirmation: preview.confirmation, confirm: true };
    expect((await writer.call("post_task_entry", { ...send, confirmation: "wrong" }, true)).error.code).toBe("PREVIEW_STALE");
    expect(remote.mock.calls.every(([, init]) => init.method !== "POST")).toBe(true);
    expect((await writer.call("post_task_entry", send)).remoteId).toBe("723");
    expect((await writer.call("post_task_entry", send, true)).error.code).toBe("VERSION_CONFLICT");
    expect(remote.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
    const analysis = await writer.call("analyze_task_code", { taskId, expectedVersion: 4, repo, paths: ["file.ts"], confirm: true });
    expect(analysis.untrustedContent.event.action.files).toEqual(["file.ts:1"]);
    expect((await writer.call("refresh_task_pr", { taskId, expectedVersion: 5, repo, number: 9 }, true)).error.fields[0]).toEqual({ field: "number", code: "NOT_ALLOWED" });
    pull = "unknot/" + taskId;
    const review = await writer.call("refresh_task_pr", { taskId, expectedVersion: 5, repo, number: 9 });
    expect(review.missing.join()).toContain("리뷰 승인");
    // 게시 실패는 사유에 따라 다르게 남긴다.
    const posts = () => remote.mock.calls.filter(([, init]) => init.method === "POST").length;
    const attempt = async (reply: () => Promise<Response>, expectError: boolean) => {
      const version = (await writer.call("get_task", { taskId })).untrustedContent.task.version;
      const entry = (await writer.call("log_task_time", { taskId, expectedVersion: version, minutes: 5, note: "추가 확인" })).untrustedContent.event.id;
      const request = { taskId, url, entry, expectedVersion: version + 1 };
      const { confirmation } = await writer.call("preview_task_post", request);
      // 게시 전에 원본을 한 번 더 조회한다. 그 조회는 성공하고 등록 요청만 실패하게 한다.
      remote.mockImplementationOnce(async () => Response.json(jiraIssue)).mockImplementationOnce(reply);
      const result = await writer.call("post_task_entry", { ...request, confirmation, confirm: true }, expectError);
      const last = (await writer.call("get_task", { taskId })).untrustedContent.task.work.events.at(-1).action;
      return { result, last, entry };
    };
    // 원본이 거절하면(4xx) 등록되지 않은 것이 확실하므로 미전송으로 남겨 다시 보낼 수 있다.
    const before = posts();
    const refused = await attempt(async () => Response.json({}, { status: 403 }), true);
    expect(refused.result.error.code).toBe("ISSUE_LOOKUP_FAILED");
    expect(refused.last).toMatchObject({ kind: "not_sent", entry: refused.entry });
    // 응답을 받지 못했거나 서버 오류면 등록 여부를 알 수 없으므로 전송 중으로 둔다.
    for (const reply of [async () => { throw new TypeError("fetch failed"); }, async () => Response.json({}, { status: 503 })]) {
      const lost = await attempt(reply, true);
      expect(lost.result.error.code).toBe("POST_UNCONFIRMED");
      expect(lost.last).toMatchObject({ kind: "sending", entry: lost.entry });
    }
    expect(posts()).toBe(before + 3);
  } finally {
    vi.unstubAllGlobals();
    t.app.env = env;
    await writer.close();
  }
});

it("표준 입출력 MCP가 원격 MCP로 권한을 확인하고 임시 Git 저장소에서 커밋과 검증을 기록한다", async () => {
  const { params } = await newTask("로컬 MCP");
  await runLocalMcpTest(tokens.admin, params.taskId);
  const result = (await admin.call(detail, "GET", "/x", { params })).body;
  expect(result.work.events.map((e: { action: { kind: string } }) => e.action.kind)).toEqual(["change", "verify"]);
});

it("PC는 본인만 선택하고 중지하며 다른 토큰은 같은 실행기로 접속할 수 없다", async () => {
  const { params } = await newTask("로컬 에이전트");
  const owner = await connectMcp(tokens.admin);
  const stranger = await connectMcp(tokens.agent);
  const deviceId = crypto.randomUUID();
  const info = { name: "local", repo, path: "/tmp/project", verify: true, qa: false, tools: [{ provider: "ollama", models: ["demo"] }], related: ["other/private"] };
  const sync = (report?: object) => owner.call("sync_local_agent", { deviceId, info, report, protocol: PROTOCOL_VERSION });
  const start = { kind: "start", deviceId, expectedVersion: 1, confirm: true, spec: { action: "verify" } };
  const send = (body: object, c = admin) => c.call(agentJob, "POST", "/x", { params, body });
  const read = (c = admin) => c.call(agentState, "GET", "/x", { params });
  try {
    // 형식 번호가 다르거나 없는 실행기는 등록하지 않고 다시 빌드하라고 알린다.
    for (const protocol of [undefined, PROTOCOL_VERSION + 1]) {
      const refused = await owner.call("sync_local_agent", { deviceId, info, protocol });
      expect(refused).toMatchObject({ outdated: true, protocol: PROTOCOL_VERSION });
      expect(refused.message).toContain("pnpm cli:build");
      expect(refused.job).toBeUndefined();
    }
    expect((await read()).body.devices).toHaveLength(0);
    await sync();
    // 이 프로젝트에 연결되지 않은 저장소 이름은 보여 주지 않는다.
    expect((await read()).body.devices[0]).toMatchObject({ id: deviceId, related: [] });
    expect((await read(agent)).body.devices).toHaveLength(0);
    expect((await stranger.call("sync_local_agent", { deviceId, info, protocol: PROTOCOL_VERSION }, true)).error.code).toBe("ACTION_NOT_ALLOWED");
    expect((await send(start, agent)).status).toBe(409);
    expect((await send({ ...start, confirm: false })).status).toBeGreaterThanOrEqual(400);
    expect((await send({ ...start, spec: { action: "verify", command: "pwd" } })).status).toBeGreaterThanOrEqual(400);
    expect((await send({ ...start, spec: { action: "analyze", paths: ["../file.ts"] } })).status).toBeGreaterThanOrEqual(400);
    const [first, second] = await Promise.all([send(start), send(start)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const { job } = await sync();
    expect(job.taskId).toBe(params.taskId);
    expect((await sync()).job).toBeUndefined();
    const progress = { jobId: job.id, log: "검증 시작" };
    await sync(progress);
    expect((await read()).body.jobs[0].report.log).toBe("검증 시작");
    expect((await read(agent)).body.jobs).toHaveLength(0);
    const stop = { kind: "stop", jobId: job.id };
    expect((await send(stop, agent)).status).toBe(409);
    expect((await send(stop)).status).toBe(200);
    expect((await sync(progress)).stop).toBe(true);
    await sync({ ...progress, finish: "cancelled", diff: "excluded" });
    const row = (await read()).body.jobs[0];
    expect(row.state).toBe("cancelled");
    expect(row.report.diff).toBeUndefined();
    // 끝난 실행에 다시 온 보고는 버린다. 처음 받은 결과가 남는다.
    expect((await sync({ ...progress, finish: "success" })).stop).toBe(true);
    expect((await read()).body.jobs[0].state).toBe("cancelled");
    expect((await send(start)).status).toBe(200);
    const { job: later } = await sync();
    t.advance(50_000);
    expect((await read()).body.devices).toHaveLength(0);
    expect((await read()).body.jobs[0].state).toBe("failed");
    // 연결이 끊겨 만료된 실행: 진행 보고는 받지 않고 중지를 알린다. 새 작업도 주지 않는다.
    expect(await sync({ jobId: later.id, log: "검증 중" })).toEqual({ stop: true });
    expect((await sync()).job).toBeUndefined();
    expect((await read()).body.jobs[0].state).toBe("failed");
    // PC가 뒤늦게 보낸 첫 결과는 받는다. 그 뒤에 온 결과와 다른 실행기의 보고는 받지 않는다.
    await sync({ jobId: later.id, log: "검증 통과", finish: "success", result: "ok" });
    expect((await read()).body.jobs[0]).toMatchObject({ id: later.id, state: "success", report: { log: "검증 통과", result: "ok" } });
    await sync({ jobId: later.id, log: "다시 보냄", finish: "failed" });
    expect((await read()).body.jobs[0]).toMatchObject({ state: "success", report: { log: "검증 통과" } });
    expect(await sync({ jobId: crypto.randomUUID(), log: "없는 실행", finish: "success" })).toEqual({ stop: true });
  } finally {
    await owner.close();
    await stranger.close();
  }
});

it("웹에서 PC에 폴더 등록을 요청하고, 등록한 폴더마다 작업을 받는다", async () => {
  const { params } = await newTask("PC 폴더");
  const owner = await connectMcp(tokens.admin);
  const stranger = await connectMcp(tokens.agent);
  const pcId = crypto.randomUUID();
  const web = { deviceId: crypto.randomUUID(), path: "/work/web", repo, verify: "pnpm run test", commands: ["pnpm run test"] };
  const server = { deviceId: crypto.randomUUID(), path: "/work/server", repo: "demo/server", commands: [] };
  const broken = { deviceId: crypto.randomUUID(), path: "/work/gone", error: "폴더가 없습니다.", commands: [] };
  const info = (folders: object[]) => ({ name: "내 PC", qa: false, tools: [{ provider: "ollama", models: ["demo"] }], folders });
  const sync = (folders: object[], extra: object = {}) => owner.call("sync_local_pc", { pcId, info: info(folders), protocol: PROTOCOL_VERSION, ...extra });
  const ask = (body: object, c = admin, id = pcId) => c.call(askPc, "POST", "/x", { params: { pcId: id }, body });
  const read = async (c = admin) => (await c.call(readPcs, "GET", "/x")).body.pcs.find((pc: { id: string }) => pc.id === pcId);
  const devices = async () => (await admin.call(agentState, "GET", "/x", { params })).body.devices;
  try {
    expect(await owner.call("sync_local_pc", { pcId, info: info([]), protocol: PROTOCOL_VERSION - 1 })).toMatchObject({ outdated: true });
    expect(await read()).toBeUndefined();
    expect(await sync([])).toEqual({ request: null, current: false, ready: [] });
    // 본인 PC만 보이고, 다른 사람이나 다른 토큰은 쓸 수 없다.
    expect(await read(agent)).toBeUndefined();
    expect((await ask({ kind: "find" }, agent)).status).toBe(404);
    expect((await ask({ kind: "find" }, admin, "x")).status).toBe(404);
    expect((await stranger.call("sync_local_pc", { pcId, info: info([]), protocol: PROTOCOL_VERSION }, true)).error.code).toBe("ACTION_NOT_ALLOWED");
    expect((await ask({ kind: "run", command: "pwd" })).status).toBeGreaterThanOrEqual(400);

    const { id } = (await ask({ kind: "find" })).body;
    expect((await sync([])).request).toEqual({ id, request: { kind: "find" } });
    expect(await sync([], { working: id })).toMatchObject({ request: null, current: true });
    const found = [{ path: web.path, repo, commands: web.commands }];
    await sync([], { answer: { id, state: "done", found, skipped: 1, limited: false } });
    expect((await read()).request).toMatchObject({ id, kind: "find", state: "done", found, skipped: 1 });

    // 취소한 요청은 PC에 알리고, 늦게 온 답은 버린다. 에이전트가 다시 시작돼 잊은 요청은 실패로 닫는다.
    const second = (await ask({ kind: "find" })).body.id;
    await sync([]);
    expect((await ask({ kind: "cancel" })).status).toBe(200);
    expect(await sync([], { working: second })).toMatchObject({ current: false });
    await sync([], { answer: { id: second, state: "done", found } });
    expect((await read()).request.state).toBe("cancelled");
    await ask({ kind: "find" });
    await sync([]);
    await sync([]);
    expect((await read()).request.state).toBe("failed");

    // 폴더마다 실행기가 하나다. 쓸 수 없는 폴더는 실행기가 되지 않는다.
    await sync([web, server, broken]);
    const [device] = await devices();
    expect(device).toMatchObject({ id: web.deviceId, name: "내 PC", repo, verify: true });
    expect((await read()).folders.map((f: { error?: string }) => !!f.error)).toEqual([false, false, true]);
    expect((await admin.call(agentJob, "POST", "/x", { params, body: { kind: "start", deviceId: web.deviceId, expectedVersion: 1, confirm: true, spec: { action: "verify" } } })).status).toBe(200);
    expect((await sync([web, server])).ready).toEqual([web.deviceId]);
    const one = { name: "내 PC", repo, path: web.path, verify: true, qa: false, tools: [{ provider: "ollama", models: ["demo"] }], related: ["demo/server"] };
    const { job } = await owner.call("sync_local_agent", { deviceId: web.deviceId, info: one, protocol: PROTOCOL_VERSION });
    expect(job.taskId).toBe(params.taskId);
    expect((await sync([web, server])).ready).toEqual([]);
    // 보고가 끊긴 실행을 닫아 다음 작업을 받을 수 있다.
    t.advance(50_000);
    expect((await ask({ kind: "find" })).status).toBe(409);
    await sync([web, server]);
    expect((await admin.call(agentJob, "POST", "/x", { params, body: { kind: "start", deviceId: web.deviceId, expectedVersion: 1, confirm: true, spec: { action: "verify" } } })).status).toBe(200);
    // 등록을 풀거나 에이전트를 끄면 바로 고를 수 없다.
    await sync([server]);
    expect(await devices()).toHaveLength(0);
    await sync([web]);
    expect(await devices()).toHaveLength(1);
    await sync([web], { disconnect: true });
    expect(await devices()).toHaveLength(0);
    expect((await read()).online).toBe(false);
  } finally {
    await owner.close();
    await stranger.close();
  }
});
