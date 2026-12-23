import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { POST as mcp } from "@/app/api/v1/mcp/route";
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
import { POST as analyze } from "@/app/api/v1/tasks/[taskId]/analysis/route";
import { githubInstallations, githubRepositories } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub, linkRepo } from "../helpers/github";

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
  const snapshot = { sha, base, approved: false, merged: false, closed: false, checksOk: true, reviews: [] };
  github.client.taskReview = async () => snapshot;
  await work.record(review);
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
  github.client.taskReview = async () => ({ sha, base, approved: false, merged: false, checksOk: true, closed: false, reviews: [] });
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
    const review = await writer.call("refresh_task_pr", { taskId, expectedVersion: 5, repo, number: 9 });
    expect(review.missing.join()).toContain("리뷰 승인");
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
  const info = { name: "local", repo, path: "/tmp/project", verify: true, qa: false, tools: [{ provider: "ollama", models: ["demo"] }] };
  const sync = (report?: object) => owner.call("sync_local_agent", { deviceId, info, report });
  const start = { kind: "start", deviceId, expectedVersion: 1, confirm: true, spec: { action: "verify" } };
  const send = (body: object, c = admin) => c.call(agentJob, "POST", "/x", { params, body });
  const read = (c = admin) => c.call(agentState, "GET", "/x", { params });
  try {
    await sync();
    expect((await read()).body.devices[0].id).toBe(deviceId);
    expect((await read(agent)).body.devices).toHaveLength(0);
    expect((await stranger.call("sync_local_agent", { deviceId, info }, true)).error.code).toBe("ACTION_NOT_ALLOWED");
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
    expect((await send(start)).status).toBe(200);
    t.advance(50_000);
    expect((await read()).body.devices).toHaveLength(0);
    expect((await sync()).job).toBeUndefined();
    expect((await read()).body.jobs[0].state).toBe("failed");
  } finally {
    await owner.close();
    await stranger.close();
  }
});
