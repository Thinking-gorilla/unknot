import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { localOrigin, localRequest } from "./local.mjs";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    output: { type: "string" },
    case: { type: "string", multiple: true },
    fixture: { type: "string" },
  },
});
const origin = localOrigin(values.origin);
const cases = ["T01", "A01", "A02", "C01", "D01", "R01"];
const selected = new Set(values.case ?? cases);
if ([...selected].some((id) => !cases.includes(id))) throw new Error("지원 단계는 T01, A01, A02, C01, D01, R01입니다.");
const tag = `[QA-${Date.now()}-${randomUUID().slice(0, 6)}]`;
const checks = [];
const fixtures = {};
const preflight = {};
const accounts = {};
const report = () => JSON.stringify({ origin, tag, preflight, fixtures, checks }, null, 2) + "\n";
if (values.output) await writeFile(values.output, report(), { flag: "wx" });
const password = process.env.UNKNOT_QA_PASSWORD ?? "unknot-dev-password-1";
const roles = {
  admin: ["admin@unknot.test", "admin"], agent: ["agent@unknot.test", "agent"],
  qa: [process.env.UNKNOT_QA_STAFF_3 ?? "qa-demo@unknot.test", "agent"],
  dev: [process.env.UNKNOT_QA_STAFF_4 ?? "dev-demo@unknot.test", "agent"],
  a: ["user@customer-a.test", "customer"], b: ["user@customer-b.test", "customer"],
};

class Blocked extends Error {}
function requireState(condition, message) {
  if (!condition) throw new Blocked(message);
}

const request = (path, options) => localRequest(origin, "/api/v1" + path, options);

async function api(who, path, expected, method, body) {
  requireState(accounts[who], `${who} 시험 세션이 필요합니다.`);
  const response = await request(path, { cookie: accounts[who].cookie, method, body });
  const data = await response.json().catch(() => null);
  assert.equal(response.status, expected, `${who} ${method ?? "GET"} ${path}: HTTP ${response.status} ${data?.error?.code ?? ""}`);
  return data;
}

const requestedRoles = new Set(["admin"]);
if (["T01", "A01", "A02", "C01", "D01"].some((id) => selected.has(id))) requestedRoles.add("agent");
if (["T01", "A01", "A02"].some((id) => selected.has(id))) requestedRoles.add("a");
if (selected.has("T01")) requestedRoles.add("b");
if (selected.has("D01")) { requestedRoles.add("qa"); requestedRoles.add("dev"); }

const health = await request("/health").then((response) => response.json()).catch(() => null);
const anonymity = await request("/auth/session").then(async (response) => response.status === 401 && (await response.json()).error?.code === "AUTH_REQUIRED").catch(() => false);
const reachable = anonymity && ["ok", "degraded"].includes(health?.status);
preflight.server = reachable ? health.status : "서버 또는 익명 인증 응답 확인 실패";
for (const key of requestedRoles) {
  const [email, role] = roles[key];
  if (!reachable) break;
  try {
    const login = await request("/auth/login", { body: { email, password } });
    const cookie = login.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
    await login.body?.cancel();
    if (!login.ok || !cookie) continue;
    const session = await request("/auth/session", { cookie });
    const { user } = await session.json();
    if (session.ok && user?.email === email && user.role === role) accounts[key] = { cookie, user };
  } catch {
    // A missing optional account blocks its scenario, while independent scenarios continue.
  }
}
preflight.accounts = Object.fromEntries([...requestedRoles].map((key) => [key, accounts[key]?.user.role ?? "차단"]));
const dmReady = ["admin", "agent", "qa", "dev"].every((key) => accounts[key]) &&
  new Set(["admin", "agent", "qa", "dev"].map((key) => accounts[key].user.id)).size === 4;
preflight.dm = selected.has("D01") ? (dmReady ? "서로 다른 내부 계정 4명 확인" : "내부 계정 4명 필요") : "미실행";

let catalog;
let approvalPolicy;
let approver;
try {
  if (requestedRoles.has("a")) catalog = await api("a", "/portal/catalog", 200);
  if (selected.has("A01") || selected.has("A02")) {
    const policies = await api("admin", "/admin/config/approval-policies", 200);
    if (catalog.types.some(({ type }) => type === "service_request")) {
      approvalPolicy = policies.items.find((policy) => policy.isActive &&
        ["admin", "agent"].some((key) => accounts[key]?.user.id === policy.approver?.id) &&
        catalog.subtypes.some(({ code }) => code === policy.subtype.code));
      approver = ["admin", "agent"].find((key) => accounts[key] && accounts[key].user.id === approvalPolicy?.approver.id);
    }
  }
} catch (error) {
  preflight.catalog = error instanceof Blocked ? error.message : "포털 양식 또는 승인 정책 조회 실패";
}
if (selected.has("A01") || selected.has("A02")) {
  preflight.approval = approvalPolicy ? { subtype: approvalPolicy.subtype.code, approver, portalVisible: true } : "지정 승인자와 활성 포털 세부 유형 확인 필요";
}

async function record(id, run) {
  if (!selected.has(id.split("-")[0])) return;
  try {
    checks.push({ id, result: "통과", observed: await run() });
  } catch (error) {
    checks.push({ id, result: error instanceof Blocked ? "차단" : "실패", observed: error.message.split("\n")[0] });
    process.exitCode = 1;
  }
  if (values.output) await writeFile(values.output, report());
}

async function createTicket(fixture, { type = "bug", subtype } = {}) {
  const row = await api("a", "/tickets", 201, "POST", {
    type, subtype, configVersion: catalog?.configVersion, title: `${tag} ${fixture}`, body: "로컬 회귀 검증용 합성 티켓",
  });
  fixtures[fixture] = { id: row.id, number: row.number };
  return "/tickets/" + row.id;
}
await record("T01", async () => {
  requireState(accounts.agent && accounts.a && accounts.b, "담당자와 고객 A·B 시험 세션이 필요합니다.");
  const path = await createTicket("T01");
  const read = await api("agent", path, 200);
  const self = accounts.agent.user.id;
  await api("agent", path, 200, "PATCH", { expectedVersion: read.version, assigneeId: self });
  const publicBody = tag + " 공개 답변";
  const internalBody = tag + " 내부 메모";
  await api("agent", `${path}/messages`, 201, "POST", { visibility: "public", body: publicBody });
  await api("agent", `${path}/messages`, 201, "POST", { visibility: "internal", body: internalBody });
  const staff = await api("agent", path, 200);
  const customer = await api("a", path, 200);
  assert.equal(staff.assignee.id, self);
  assert(staff.messages.some((row) => row.body === internalBody && row.visibility === "internal"));
  assert(customer.messages.some((row) => row.body === publicBody && row.visibility === "public"));
  assert(!customer.messages.some((row) => row.body === internalBody));
  assert.equal((await api("b", path, 404)).error.code, "RESOURCE_NOT_FOUND");
  return fixtures.T01.number + " 배정·공개 답변·내부 메모 저장, 고객 A 공개 답변만 조회, 고객 B 404";
});
await record("A01", async () => {
  requireState(approvalPolicy, "포털 세부 유형과 연결된 승인 정책이 필요합니다.");
  const path = await createTicket("A01", { type: "service_request", subtype: approvalPolicy.subtype.code });
  const pending = await api(approver, `${path}/approval`, 200);
  assert.equal(pending.state, "pending");
  assert.equal(pending.canDecide, true);
  const approved = await api(approver, `${path}/approval-decisions`, 200, "POST", { requestId: pending.requests[0].id, decision: "approve" });
  assert.equal(approved.state, "approved");
  assert.equal((await api(approver, `${path}/approval`, 200)).state, "approved");
  return fixtures.A01.number + " pending → approved, 재조회 유지";
});
await record("A02", async () => {
  requireState(approvalPolicy, "포털 세부 유형과 연결된 승인 정책이 필요합니다.");
  const nonApprover = approver === "agent" ? "admin" : "agent";
  requireState(accounts[nonApprover], "지정 승인자와 별도의 내부 시험 계정이 필요합니다.");
  const path = await createTicket("A02", { type: "service_request", subtype: approvalPolicy.subtype.code });
  const pending = await api(nonApprover, `${path}/approval`, 200);
  assert.equal(pending.state, "pending");
  assert.equal(pending.canDecide, false);
  const requestId = pending.requests[0].id;
  const denied = await api(nonApprover, `${path}/approval-decisions`, 403, "POST", { requestId, decision: "approve" });
  assert.equal(denied.error.code, "ACTION_NOT_ALLOWED");
  const reason = tag + " 요청 근거 보완";
  const rejected = await api(approver, `${path}/approval-decisions`, 200, "POST", { requestId, decision: "reject", reason });
  assert.equal(rejected.state, "rejected");
  const stale = await api(approver, `${path}/approval-decisions`, 409, "POST", { requestId, decision: "approve" });
  assert.equal(stale.error.code, "INVALID_TRANSITION");
  const saved = await api(approver, `${path}/approval`, 200);
  assert.equal(saved.state, "rejected");
  assert.equal(saved.requests[0].reason, reason);
  return fixtures.A02.number + " 미지정 승인 403, rejected 및 사유 저장, 중복 결정 409 INVALID_TRANSITION";
});
await record("C01", async () => {
  requireState(accounts.admin && accounts.agent, "관리자와 담당자 시험 세션이 필요합니다.");
  const name = tag + " 보관";
  const { id } = await api("admin", "/work-channels", 201, "POST", { name, description: "로컬 회귀 검증", events: [] });
  fixtures.C01 = { id, name };
  const path = `/work-channels/${id}`;
  const root = await api("admin", `${path}/messages`, 201, "POST", { body: tag + " 채널 원문" });
  await api("agent", `${path}/messages`, 201, "POST", { body: tag + " 스레드 답글", parentId: root.id });
  const before = await api("admin", `${path}/messages`, 200);
  assert(before.items.some((row) => row.id === root.id && row.replyCount === 1));
  await api("admin", path, 204, "PATCH", { action: "archive" });
  const channels = await api("admin", "/work-channels", 200);
  assert(!channels.items.some((row) => row.id === id));
  await api("admin", `${path}/messages`, 404);
  return "채널·원문·답글 생성, 보관 HTTP 204, 활성 목록 제외 및 메시지 조회 HTTP 404";
});
function expectConversation(list, id) {
  const conversation = list.items.find((row) => row.id === id);
  assert(conversation, "대화가 참여자의 목록에 없습니다.");
  return conversation;
}
async function newConversation(sender, participants) {
  const recipients = participants.map((key) => accounts[key].user.id);
  const before = await api(sender, "/direct-messages?limit=100", 200);
  requireState(!before.nextCursor, "기존 대화 전체를 확인할 수 없습니다.");
  const matching = before.items.some(({ people }) => people.length === recipients.length && people.every(({ id }) => recipients.includes(id)));
  requireState(!matching, "같은 참여자의 대화가 이미 있습니다. 새 시험 픽스처를 사용하세요.");
  const result = await api(sender, "/direct-messages", 201, "POST", { recipients });
  assert(!before.items.some(({ id }) => id === result.id), "새 대화 ID가 필요합니다.");
  return result.id;
}
async function connect(who) {
  const stop = new AbortController();
  const changeFrame = "event: change\ndata: {}\n\n";
  try {
    const response = await request("/direct-messages/stream", {
      cookie: accounts[who].cookie,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    async function waitFor(text) {
      while (!pending.includes(text)) {
        const { done, value } = await reader.read();
        assert(!done, "기대 SSE 프레임 전에 연결이 닫혔습니다.");
        pending += decoder.decode(value, { stream: true });
      }
      pending = pending.slice(pending.indexOf(text) + text.length);
    }
    await waitFor(": connected");
    // The server sends an initial change after the LISTEN subscription is ready.
    await waitFor(changeFrame);
    return { event: () => waitFor(changeFrame), close: () => stop.abort() };
  } catch (error) {
    stop.abort();
    throw error;
  }
}
await record("D01-1:1", async () => {
  requireState(dmReady, "서로 다른 내부 계정 네 개가 필요합니다.");
  const id = await newConversation("qa", ["agent"]);
  fixtures["D01-1:1"] = { id };
  const path = `/direct-messages/${id}`;
  const body = tag + " 1:1 메시지";
  const stream = await connect("agent");
  try {
    await api("qa", path, 201, "POST", { clientId: randomUUID(), body });
    await stream.event();
    assert((await api("agent", path, 200)).items.some((message) => message.body === body));
    await api("dev", path, 404);
    return "수신자 SSE change 수신, 1:1 메시지 저장 조회, 비참여자 404";
  } finally {
    stream.close();
  }
});
await record("D01-그룹", async () => {
  requireState(dmReady, "서로 다른 내부 계정 네 개가 필요합니다.");
  const id = await newConversation("admin", ["agent", "qa"]);
  fixtures["D01-그룹"] = { id };
  const path = `/direct-messages/${id}`;
  const body = tag + " 그룹 메시지";
  const receiver = await connect("agent");
  try {
    const outsider = await connect("dev");
    try {
      const outsiderEvent = outsider.event().then(() => "change", () => "closed");
      const sent = await api("admin", path, 201, "POST", { clientId: randomUUID(), body });
      await receiver.event();
      assert((await api("agent", path, 200)).items.some((message) => message.id === sent.id && message.body === body));
      assert.equal(expectConversation(await api("qa", "/direct-messages?limit=100", 200), id).unreadCount, 1);
      assert.equal(await Promise.race([outsiderEvent, setTimeout(1_000, "quiet")]), "quiet", "비참여자 스트림에서 추가 이벤트가 발생했거나 연결이 닫혔습니다.");
      assert(!(await api("dev", "/direct-messages?limit=100", 200)).items.some((conversation) => conversation.id === id));
      await api("dev", path, 404);
      receiver.close();

      const offline = await api("qa", path, 201, "POST", { clientId: randomUUID(), body: tag + " 재연결 전 발송" });
      const reconnected = await connect("agent");
      try {
        assert((await api("agent", path, 200)).items.some((message) => message.id === offline.id));
        await api("agent", path, 204, "PATCH", { messageId: offline.id });
        assert.equal(expectConversation(await api("agent", "/direct-messages?limit=100", 200), id).unreadCount, 0);
      } finally {
        reconnected.close();
      }
      return "3명 참여, SSE change 수신, 미열람 1, 비참여자 목록 제외·상세 404·1초 동안 추가 이벤트 없음, 재접속 이력 및 읽음 확인";
    } finally {
      outsider.close();
    }
  } finally {
    receiver.close();
  }
});

await record("R01", async () => {
  const projects = await api("admin", "/projects", 200);
  if (!values.fixture) {
    for (const { id } of projects.items) {
      const list = await api("admin", `/projects/${id}/repositories`, 200);
      if (list.items.some(({ removedAt }) => !removedAt)) {
        preflight.releaseRepository = "연결 저장소 확인";
        throw new Blocked("후보 조회는 로컬 GitHub 픽스처에서만 실행합니다.");
      }
    }
    preflight.releaseRepository = "연결 저장소 없음";
    throw new Blocked("fixture.ts 또는 저장소별 릴리스 통합 테스트를 사용하세요.");
  }
  const manifest = JSON.parse(await readFile(values.fixture, "utf8"));
  const uuid = /^[0-9a-f-]{36}$/i;
  requireState(manifest.origin === origin && uuid.test(manifest.projectId) && uuid.test(manifest.repositoryId) &&
    projects.items.some(({ id, name }) => id === manifest.projectId && name === "QA 릴리즈 프로젝트") &&
    manifest.repoName === "unknot-qa/release-fixture", "로컬 릴리즈 픽스처 정보가 대상과 다릅니다.");
  const path = `/projects/${manifest.projectId}/repositories/${manifest.repositoryId}`;
  const repo = await api("admin", path, 200);
  requireState(repo.repository.fullName === manifest.repoName && repo.usable, "로컬 릴리즈 저장소에 접근할 수 없습니다.");
  preflight.releaseRepository = "로컬 시험 저장소 확인";
  assert.deepEqual(repo.releaseBranches, { dev: "develop", stage: "preprod", prod: "main" });
  const candidate = (await api("admin", path + "/release-branches", 200)).items.find(({ number }) => number === 1);
  assert(candidate, "로컬 릴리즈 후보 PR 1번이 필요합니다.");
  const notes = tag + " QA 릴리즈 초안";
  const created = await api("admin", path + "/releases", 201, "POST", {
    name: tag, notes, environment: "stage",
    branches: [{ number: candidate.number, sha: candidate.sha }], expectedRepositoryVersion: repo.version,
  });
  const updated = await api("admin", path + "/releases/" + created.id, 200, "PATCH", {
    name: tag, notes: notes + " 수정", expectedVersion: created.version, branches: created.branches.map(({ number, sha }) => ({ number, sha })),
  });
  const saved = (await api("admin", path + "/releases", 200)).items.find(({ id }) => id === created.id);
  assert.equal(updated.notes, notes + " 수정");
  assert.equal(saved.notes, updated.notes);
  assert.equal(saved.targetBranch, "preprod");
  fixtures.R01 = { id: saved.id, path: manifest.releasePath };
  return "dev·stage·prod 매핑, 합성 PR 후보, stage 릴리즈 노트 생성·수정 및 재조회";
});

console.log(report().trimEnd());
