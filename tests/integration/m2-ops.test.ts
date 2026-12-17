import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as putRules } from "@/app/api/v1/admin/assignment-rules/route";
import { PATCH as patchOrg } from "@/app/api/v1/admin/organization/route";
import { POST as createTeam } from "@/app/api/v1/admin/teams/route";
import { PUT as putTeamMembers } from "@/app/api/v1/admin/teams/[teamId]/members/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { POST as completeCycle } from "@/app/api/v1/cycles/[cycleId]/complete/route";
import { POST as confirmStage } from "@/app/api/v1/cycles/[cycleId]/confirmations/route";
import { POST as confirmScope } from "@/app/api/v1/cycles/[cycleId]/scope/route";
import { POST as approveDraft } from "@/app/api/v1/drafts/[draftId]/approve/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/v1/notification-settings/route";
import { GET as listNotifications } from "@/app/api/v1/notifications/route";
import { POST as readNotifications } from "@/app/api/v1/notifications/read/route";
import { GET as listProjects, POST as createProject } from "@/app/api/v1/projects/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { GET as listTasks, POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { GET as queueSummary } from "@/app/api/v1/queue-summary/route";
import { GET as getTask, PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { POST as createDraft } from "@/app/api/v1/tickets/[ticketId]/drafts/route";
import { POST as addMessage } from "@/app/api/v1/tickets/[ticketId]/messages/route";
import { POST as recordDisposition } from "@/app/api/v1/tickets/[ticketId]/no-deploy-dispositions/route";
import { GET as candidates } from "@/app/api/v1/tickets/[ticketId]/participant-candidates/route";
import { POST as addParticipant } from "@/app/api/v1/tickets/[ticketId]/participants/route";
import { DELETE as removeParticipant } from "@/app/api/v1/tickets/[ticketId]/participants/[userId]/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as logTime } from "@/app/api/v1/tickets/[ticketId]/time-entries/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { PATCH as patchTime } from "@/app/api/v1/time-entries/[entryId]/route";
import { POST as voidTime } from "@/app/api/v1/time-entries/[entryId]/void/route";
import { apiTokens, customers, mailDeliveries, notifications, organizations, tickets, users, type TokenScope } from "@/server/db/schema";
import { OPERATIONS } from "@/server/openapi/registry";
import { randomToken, sha256 } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { renderMail } from "@/server/services/mail";
import { sweepWaiting } from "@/server/services/ticket-ops";
import { client, createTestApp, type Reply } from "../helpers/app";
import { resetDb, TEST_SECRET, APP_URL } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const DAY = 86_400_000;
let n = 0;
const key = () => `m2-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.1" });
const agentA = client({ ip: "198.51.100.2" });
const agentAll = client({ ip: "198.51.100.3" });
const custA1 = client({ ip: "198.51.100.4" });
const custA2 = client({ ip: "198.51.100.5" });
const custB = client({ ip: "198.51.100.6" });
const u: Record<string, typeof users.$inferSelect> = {};
const tokens: Record<string, string> = {};
let orgId = 0;

/** 응답이 계약 문서(OpenAPI 등록부)의 스키마와 맞는지 본다. 토큰 호출에 쓴다. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function documented(operationId: string, reply: Reply<any>) {
  const op = OPERATIONS.find((o) => o.operationId === operationId)!;
  const doc = op.responses[reply.status];
  expect(doc, `${operationId} 가 문서에 없는 상태 ${reply.status}: ${JSON.stringify(reply.body)}`).toBeTruthy();
  if (doc.schema) expect(doc.schema.safeParse(reply.body).error?.issues ?? [], `${operationId} 응답이 문서와 다르다`).toEqual([]);
  covered.add(operationId);
  return reply;
}
const covered = new Set<string>();

async function token(name: string, userId: number, scopes: TokenScope[]) {
  const value = `unk_${randomToken(32)}`;
  await t.db.insert(apiTokens).values({
    organizationId: orgId,
    userId,
    name,
    tokenPrefix: value.slice(0, 12),
    tokenHash: sha256(value),
    scopes,
    expiresAt: new Date(Date.now() + 365 * DAY),
    createdBy: userId,
  });
  tokens[name] = value;
  return client({ token: value, ip: `198.51.100.${100 + Object.keys(tokens).length}` });
}

async function signIn(c: ReturnType<typeof client>, email: string) {
  expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email, password: PASSWORD } })).status).toBe(200);
}

const detail = (c: ReturnType<typeof client>, id: string) => c.call(getTicket, "GET", `/api/v1/tickets/${id}`, { params: { ticketId: id } });
const move = (c: ReturnType<typeof client>, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });
const say = (c: ReturnType<typeof client>, id: string, body: object, k = key()) =>
  c.call(addMessage, "POST", "/x", { params: { ticketId: id }, body, headers: { "idempotency-key": k } });
async function newTicket(c: ReturnType<typeof client>, title = "로그인이 안 됩니다") {
  const reply = await c.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title, body: "오류가 납니다." }, headers: { "idempotency-key": key() } });
  expect(reply.status).toBe(201);
  return reply.body;
}

let teamId = "";

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  orgId = org.id;
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  const make = async (k: string, role: "admin" | "agent" | "customer" | "customer_admin", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m2.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agentA", "agent", { allCustomers: true });
  await make("agentAll", "agent", { allCustomers: true });
  await make("custA1", "customer", { customerId: a.id });
  await make("custA2", "customer", { customerId: a.id });
  await make("custB", "customer", { customerId: b.id });
  for (const [c, k] of [[admin, "admin"], [agentA, "agentA"], [agentAll, "agentAll"], [custA1, "custA1"], [custA2, "custA2"], [custB, "custB"]] as const) await signIn(c, `${k}@m2.test`);

  // 팀과 기본 배정 규칙: 모든 티켓 → 1차 지원(담당 agentA)
  const team = await admin.call(createTeam, "POST", "/x", { body: { name: "1차 지원" } });
  expect(team.status).toBe(201);
  teamId = team.body.id;
  expect((await admin.call(putTeamMembers, "PUT", "/x", { params: { teamId }, body: { userIds: [u.agentA.publicId] } })).status).toBe(200);
  const rules = await admin.call(putRules, "PUT", "/x", { body: { items: [{ projectId: null, ticketType: null, teamId, assigneeId: u.agentA.publicId }] } });
  expect(rules.status).toBe(200);
  expect(rules.body.items[0].assignee.name).toBe("agentA");
});
afterAll(t.close);

describe("분류·배정", () => {
  it("접수하면 기본 배정 규칙으로 팀·담당자가 정해지고 담당자에게 알린다", async () => {
    const ticket = await newTicket(custA1);
    const staffView = await detail(agentA, ticket.id);
    expect(staffView.body.team.name).toBe("1차 지원");
    expect(staffView.body.assignee.name).toBe("agentA");
    expect(staffView.body.classification).toEqual({ urgency: "medium", impact: "medium", priority: "p3" });
    const [notice] = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.agentA.id), eq(notifications.kind, "ticket_assigned")));
    expect(notice.detail).toMatchObject({ number: ticket.number });
    // 고객에게는 담당자·팀·분류가 보이지 않는다.
    const customerView = await detail(custA1, ticket.id);
    expect(customerView.body).not.toHaveProperty("assignee");
    expect(customerView.body).not.toHaveProperty("classification");
    expect(customerView.body.customerStatus).toBe("received");
  });

  it("긴급도·영향도로 우선순위를 정하고, 오래된 버전으로 바꾸면 409", async () => {
    const ticket = await newTicket(custA1);
    expect((await custA1.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: 1, urgency: "high" } })).status).toBe(403);
    const changed = await agentA.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, urgency: "critical", impact: "high" } });
    expect(changed.status).toBe(200);
    expect(changed.body.classification.priority).toBe("p1");
    const stale = await agentAll.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, impact: "low" } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");
    // 팀 구성원이 아닌 사람을 담당자로 정하면 거절한다.
    const outsider = await agentA.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: changed.body.version, assigneeId: u.agentAll.publicId } });
    expect(outsider.status).toBe(422);
    expect(outsider.body.error.fields[0].field).toBe("assigneeId");
  });
});

describe("답변·메모와 상태 전이", () => {
  let id = "";

  it("내부 메모는 고객에게 보이지 않고, 멘션된 직원에게 알린다", async () => {
    id = (await newTicket(custA1, "결제 오류")).id;
    expect((await say(custA1, id, { visibility: "internal", body: "몰래" })).status).toBe(422);
    const bad = await say(agentA, id, { visibility: "internal", body: "고객 멘션", mentions: [u.custA1.publicId] });
    expect(bad.status).toBe(422);
    const note = await say(agentA, id, { visibility: "internal", body: "로그 확인 필요", mentions: [u.agentAll.publicId] });
    expect(note.status).toBe(201);
    expect(note.body.message.purpose).toBe("note");
    const mention = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.agentAll.id), eq(notifications.kind, "mentioned")));
    expect(mention).toHaveLength(1);
    const customer = await detail(custA1, id);
    expect(customer.body.messages).toEqual([]);
    expect(JSON.stringify(customer.body)).not.toContain("로그 확인 필요");
  });

  it("같은 제출 키로 다시 보내면 글을 한 번만 남긴다", async () => {
    const k = key();
    const first = await say(agentA, id, { visibility: "internal", body: "한 번만" }, k);
    const again = await say(agentA, id, { visibility: "internal", body: "한 번만" }, k);
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.message.id).toBe(first.body.message.id);
    expect((await say(agentA, id, { visibility: "internal", body: "다른 내용" }, k)).status).toBe(409);
  });

  it("답변 대기 중 요청자가 답하면 처리 중으로 돌아가고 대기 시간이 쌓인다", async () => {
    let v = (await detail(agentA, id)).body.version;
    expect((await move(agentA, id, { action: "wait", expectedVersion: v })).status).toBe(422);
    const started = await move(agentA, id, { action: "start", expectedVersion: v });
    expect(started.body.status).toBe("in_progress");
    const waiting = await move(agentA, id, { action: "wait", expectedVersion: started.body.version, message: "재현 화면을 보내 주세요." });
    expect(waiting.body.status).toBe("waiting_for_requester");
    expect(waiting.body.times.firstResponseAt).not.toBeNull();
    expect((await detail(custA1, id)).body.customerStatus).toBe("waiting_for_you");
    t.advance(60_000);
    const reply = await say(custA1, id, { visibility: "public", body: "화면 첨부합니다." });
    expect(reply.status).toBe(201);
    expect(reply.body.ticket.status).toBe("in_progress");
    const staff = await detail(agentA, id);
    expect(staff.body.times.waitingSeconds).toBeGreaterThanOrEqual(60);
    expect(staff.body.times.waitingSince).toBeNull();
    // 공개 답변 알림 메일이 큐에 들어갔고, 고객용 메일에는 담당자 이름이 없다.
    const [mail] = await t.db.select().from(mailDeliveries).where(and(eq(mailDeliveries.kind, "ticket_notice"), eq(mailDeliveries.toEmail, "custa1@m2.test")));
    const rendered = await renderMail({ db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async () => undefined }, mail);
    expect(rendered!.text).not.toContain("agentA");
    expect(rendered!.text).toContain(`/portal/tickets/${id}`);
    v = staff.body.version;
    void v;
  });

  it("해결·종료는 담당자와 관리자만, 요청자는 다시 열거나 확인한다", async () => {
    let v = (await detail(agentA, id)).body.version;
    const notMine = await move(agentAll, id, { action: "resolve", expectedVersion: v, message: "해결" });
    expect(notMine.status).toBe(403);
    const resolved = await move(agentA, id, { action: "resolve", expectedVersion: v, message: "설정을 고쳤습니다." });
    expect(resolved.body.status).toBe("resolved");
    const customer = await detail(custA1, id);
    expect(customer.body.can).toEqual(expect.arrayContaining(["confirm", "reopen"]));
    expect(customer.body.workSummary).toMatchObject({ through: "resolved" });
    const fromStaff = customer.body.messages.find((m: { purpose: string }) => m.purpose === "resolution");
    expect(fromStaff.author.name).toBe("지원팀");
    expect((await move(custA1, id, { action: "reopen", expectedVersion: resolved.body.version })).status).toBe(422);
    t.advance(60_000);
    const reopened = await move(custA1, id, { action: "reopen", expectedVersion: resolved.body.version, message: "아직 안 됩니다." });
    expect(reopened.body.status).toBe("in_progress");
    expect(reopened.body.workSummary.through).toBe("now");
    expect(reopened.body.workSummary.elapsedSeconds).toBeGreaterThan(customer.body.workSummary.elapsedSeconds);
    v = (await detail(agentA, id)).body.version;
    expect((await detail(agentA, id)).body.reopenCount).toBe(1);
    const again = await move(agentA, id, { action: "resolve", expectedVersion: v, message: "다시 고쳤습니다." });
    t.advance(60_000);
    const closed = await move(custA1, id, { action: "confirm", expectedVersion: again.body.version });
    expect(closed.body.status).toBe("closed");
    expect(closed.body.workSummary).toEqual(again.body.workSummary);
    expect(closed.body.closeReasonText).toBe("요청자 확인");
    expect((await move(custA1, id, { action: "confirm", expectedVersion: closed.body.version })).body.error.code).toBe("INVALID_TRANSITION");
  });

  it("종료 뒤 요청자의 답은 재오픈 요청이 되고, 담당자는 다시 열거나 안내로 마친다", async () => {
    expect((await say(agentA, id, { visibility: "public", body: "추가 안내" })).body.error.code).toBe("TICKET_CLOSED");
    const request = await say(custA1, id, { visibility: "public", body: "또 안 됩니다." });
    expect(request.status).toBe(201);
    expect(request.body.message.purpose).toBe("reopen_request");
    const staff = await detail(agentA, id);
    expect(staff.body.reopenRequestedAt).not.toBeNull();
    expect(staff.body.can).toContain("dismiss_reopen_request");
    const [notice] = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.agentA.id), eq(notifications.kind, "reopen_requested")));
    expect(notice).toBeTruthy();
    const dismissed = await move(agentA, id, { action: "dismiss_reopen_request", expectedVersion: staff.body.version, message: "새 요청으로 접수해 주세요." });
    expect(dismissed.body.status).toBe("closed");
    expect(dismissed.body.reopenRequestedAt).toBeNull();
  });
});

describe("참여자", () => {
  it("요청자는 같은 고객사 계정만 참여자로 넣고, 자기가 넣은 사람만 뺀다", async () => {
    const ticket = await newTicket(custA1, "참여자 시험");
    const found = await custA1.call(candidates, "GET", "/x?query=cust", { params: { ticketId: ticket.id } });
    expect(found.body.items.map((i: { name: string }) => i.name)).toEqual(["custA2"]);
    expect((await custA1.call(addParticipant, "POST", "/x", { params: { ticketId: ticket.id }, body: { userId: u.custB.publicId } })).status).toBe(422);
    const added = await custA1.call(addParticipant, "POST", "/x", { params: { ticketId: ticket.id }, body: { userId: u.custA2.publicId } });
    expect(added.body.participants.map((p: { name: string }) => p.name)).toEqual(["custA1", "custA2"]);
    expect((await detail(custA2, ticket.id)).status).toBe(200);
    expect((await detail(custB, ticket.id)).status).toBe(404);
    const removeRequester = await custA2.call(removeParticipant, "DELETE", "/x", { params: { ticketId: ticket.id, userId: u.custA1.publicId } });
    expect(removeRequester.status).toBe(403);
    const removed = await custA1.call(removeParticipant, "DELETE", "/x", { params: { ticketId: ticket.id, userId: u.custA2.publicId } });
    expect(removed.status).toBe(200);
    expect((await detail(custA2, ticket.id)).status).toBe(404);
  });
});

describe("토큰: 초안·메모·투입시간 (계약 문서와 대조)", () => {
  let staffApi: ReturnType<typeof client>;
  let customerApi: ReturnType<typeof client>;
  let id = "";

  beforeAll(async () => {
    staffApi = await token("staff", u.agentA.id, ["tickets:read", "tickets:write", "notes:write", "projects:read", "projects:write"]);
    customerApi = await token("customer", u.custA1.id, ["tickets:read", "tickets:write"]);
    id = (await newTicket(custA1, "토큰 시험")).id;
  });

  it("직원 토큰은 공개 답변을 직접 남기지 못하고 초안을 만든다. 담당자가 승인하면 공개 답변이 된다", async () => {
    const direct = await say(staffApi, id, { visibility: "public", body: "바로 답변" });
    expect(direct.status).toBe(403);
    expect(direct.body.error.code).toBe("TOKEN_NOT_ALLOWED");
    const note = documented("addTicketMessage", await say(staffApi, id, { visibility: "internal", body: "토큰 메모" }));
    expect(note.status).toBe(201);
    const k = key();
    const draft = documented("createReplyDraft", await staffApi.call(createDraft, "POST", "/x", { params: { ticketId: id }, body: { body: "초안입니다." }, headers: { "idempotency-key": k } }));
    expect(draft.status).toBe(201);
    expect((await staffApi.call(createDraft, "POST", "/x", { params: { ticketId: id }, body: { body: "초안입니다." }, headers: { "idempotency-key": k } })).status).toBe(200);
    expect((await detail(custA1, id)).body.messages).toEqual([]);
    expect((await staffApi.call(approveDraft, "POST", "/x", { params: { draftId: draft.body.id }, body: {} })).status).toBe(403);
    const approved = await agentA.call(approveDraft, "POST", "/x", { params: { draftId: draft.body.id }, body: { body: "고친 답변입니다." } });
    expect(approved.status).toBe(200);
    expect(approved.body.drafts).toEqual([]);
    const customer = await detail(custA1, id);
    expect(customer.body.messages.map((m: { body: string }) => m.body)).toEqual(["고친 답변입니다."]);
  });

  it("토큰의 상태 전이는 직원 start·wait, 고객 confirm·reopen 만 된다", async () => {
    const before = documented("getTicket", await detail(staffApi, id));
    const started = documented("transitionTicket", await move(staffApi, id, { action: "start", expectedVersion: before.body.version }));
    expect(started.body.status).toBe("in_progress");
    expect((await move(staffApi, id, { action: "resolve", expectedVersion: started.body.version, message: "해결" })).body.error.code).toBe("TOKEN_NOT_ALLOWED");
    const updated = documented("updateTicket", await staffApi.call(patchTicket, "PATCH", "/x", { params: { ticketId: id }, body: { expectedVersion: started.body.version, impact: "high" } }));
    expect(updated.body.classification.priority).toBe("p2");
    const reply = documented("addTicketMessage", await say(customerApi, id, { visibility: "public", body: "고객 토큰 답변" }));
    expect(reply.status).toBe(201);
    expect((await move(customerApi, id, { action: "start", expectedVersion: 1 })).body.error.code).toBe("TOKEN_NOT_ALLOWED");
  });

  it("투입시간을 기록하고 취소하면 합계를 다시 계산한다", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(t.app.now());
    const future = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(t.app.now().getTime() + 2 * DAY));
    expect((await staffApi.call(logTime, "POST", "/x", { params: { ticketId: id }, body: { workDate: future, minutes: 30, note: "미래" } })).status).toBe(422);
    const first = documented("logTime", await staffApi.call(logTime, "POST", "/x", { params: { ticketId: id }, body: { workDate: today, minutes: 30, note: "원인 분석" } }));
    await agentA.call(logTime, "POST", "/x", { params: { ticketId: id }, body: { workDate: today, minutes: 45, note: "수정" } });
    expect((await detail(agentA, id)).body.times.timeSpentMinutes).toBe(75);
    expect((await agentAll.call(voidTime, "POST", "/x", { params: { entryId: first.body.id } })).status).toBe(403);
    expect((await agentA.call(voidTime, "POST", "/x", { params: { entryId: first.body.id } })).status).toBe(200);
    const after = await detail(agentA, id);
    expect(after.body.times.timeSpentMinutes).toBe(45);
    expect(after.body.timeEntries.find((e: { id: string }) => e.id === first.body.id).voidedAt).not.toBeNull();
  });

  it("공개 투입 내역은 유효한 기록만 단계별로 합산하고 작업자·메모를 숨긴다", async () => {
    const ticket = await newTicket(custA1, "단계별 투입시간 시험");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(t.app.now());
    const params = { ticketId: ticket.id };
    const log = (minutes: number, phase?: string) =>
      agentA.call(logTime, "POST", "/x", { params, body: { workDate: today, minutes, phase, note: "고객 비공개 작업 메모" } });
    expect((await log(30, "invalid-phase")).status).toBe(422);
    const first = await log(30, "analysis");
    const second = await log(45, "analysis");
    const verification = await log(60, "verification");
    const legacy = await log(45);
    const canceled = await log(15, "verification");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(verification.status).toBe(201);
    expect(legacy.body.phase).toBeNull();
    expect((await agentA.call(voidTime, "POST", "/x", { params: { entryId: canceled.body.id } })).status).toBe(200);
    const patched = await agentA.call(patchTime, "PATCH", "/x", { params: { entryId: verification.body.id }, body: { phase: "deployment" } });
    expect(patched.body.phase).toBe("deployment");
    const customerView = documented("getTicket", await detail(customerApi, ticket.id));
    expect(customerView.body.workSummary).toMatchObject({
      totalMinutes: 180,
      byPhase: [{ phase: "analysis", minutes: 75 }, { phase: "deployment", minutes: 60 }, { phase: null, minutes: 45 }],
    });
    expect(customerView.body).not.toHaveProperty("timeEntries");
    expect(JSON.stringify(customerView.body)).not.toContain("고객 비공개 작업 메모");
    expect((await detail(custB, ticket.id)).status).toBe(404);
  });

  it("담당자 목록 거르기와 운영 현황의 숫자가 같다", async () => {
    await t.db.update(tickets).set({ assigneeUserId: null }).where(eq(tickets.title, "참여자 시험"));
    const summary = documented("getQueueSummary", await staffApi.call(queueSummary, "GET", "/x"));
    const unassigned = await agentA.call(listTickets, "GET", `/api/v1${summary.body.links.unassigned}&limit=100`);
    expect(unassigned.status).toBe(200);
    expect(unassigned.body.items).toHaveLength(summary.body.now.unassigned);
    expect(summary.body.now.unassigned).toBe(1);
    const open = await agentA.call(listTickets, "GET", `/api/v1${summary.body.links.open}&limit=100`);
    expect(open.body.items).toHaveLength(summary.body.now.open);
    const ages = Object.values(summary.body.age as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(ages).toBe(summary.body.now.open);
    const mine = documented("listTickets", await staffApi.call(listTickets, "GET", "/api/v1/tickets?scope=all&assignee=me&priority=p2"));
    expect(mine.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
    expect((await custA1.call(listTickets, "GET", "/api/v1/tickets?assignee=me")).status).toBe(403);
    expect((await custA1.call(queueSummary, "GET", "/x")).status).toBe(403);
  });
});

describe("티켓 처리 및 투입 내역", () => {
  it("해결 없이 종료되면 종료까지의 경과 시간을 보여 준다", async () => {
    const ticket = await newTicket(custA1, "직접 종료 처리 내역");
    expect(ticket.workSummary).toMatchObject({ totalMinutes: 0, byPhase: [], through: "now" });
    t.advance(120_000);
    const disposition = await agentA.call(recordDisposition, "POST", "/x", {
      params: { ticketId: ticket.id },
      body: { expectedVersion: ticket.version, reason: "withdrawn", evidence: "요청자의 철회 확인", customerMessage: "요청을 철회했습니다." },
    });
    expect(disposition.status).toBe(200);
    const closed = await detail(custA1, ticket.id);
    expect(closed.body.status).toBe("closed");
    expect(closed.body.workSummary.through).toBe("closed");
    expect(closed.body.workSummary.elapsedSeconds).toBeGreaterThanOrEqual(120);
    t.advance(60_000);
    expect((await detail(custA1, ticket.id)).body.workSummary).toEqual(closed.body.workSummary);
  });
});

describe("프로젝트·주기·작업", () => {
  let projectId = "";
  let cycleId = "";
  let ticketId = "";
  let staffApi: ReturnType<typeof client>;

  beforeAll(async () => {
    staffApi = client({ token: tokens.staff, ip: "198.51.100.200" });
  });

  it("프로젝트를 만들면 첫 주기가 계획 단계로 열리고 고객에게는 보이지 않는다", async () => {
    const created = await agentA.call(createProject, "POST", "/x", { body: { name: "포털 개편", goal: "첫 화면 속도 개선" } });
    expect(created.status).toBe(201);
    projectId = created.body.id;
    cycleId = created.body.cycle.id;
    expect(created.body.cycle).toMatchObject({ number: 1, stage: "planning" });
    expect(created.body.members).toEqual([{ id: u.agentA.publicId, name: "agentA", role: "owner" }]);
    expect((await custA1.call(listProjects, "GET", "/x")).status).toBe(404);
    const list = documented("listProjects", await staffApi.call(listProjects, "GET", "/x"));
    expect(list.body.items.map((p: { name: string }) => p.name)).toContain("포털 개편");
    // 구성원이 아니면 작업을 만들 수 없다.
    const outsider = await agentAll.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "남의 작업" } });
    expect(outsider.status).toBe(403);
  });

  it("범위 확정 → 작업 완료 → QA·운영 반영 근거 → 티켓 종료 순으로 단계가 넘어가고 완료하면 다음 주기를 연다", async () => {
    const scoped = await agentA.call(confirmScope, "POST", "/x", { params: { cycleId }, body: { reason: "고객 합의" } });
    expect(scoped.body.cycle.stage).toBe("development");
    const k = key();
    const task = documented("createTask", await staffApi.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "캐시 적용", cycleId, assigneeId: u.agentAll.publicId }, headers: { "idempotency-key": k } }));
    expect(task.status).toBe(201);
    expect((await staffApi.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "캐시 적용", cycleId, assigneeId: u.agentAll.publicId }, headers: { "idempotency-key": k } })).status).toBe(200);
    expect((await staffApi.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "키 없음" } })).status).toBe(400);
    const [assigned] = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.agentAll.id), eq(notifications.kind, "task_assigned")));
    expect(assigned).toBeTruthy();
    documented("listTasks", await staffApi.call(listTasks, "GET", `/x?cycle=${cycleId}`, { params: { projectId } }));

    // 티켓을 이 주기에 연결한다.
    ticketId = (await newTicket(custA1, "주기 티켓")).id;
    const v = (await detail(agentA, ticketId)).body.version;
    const linked = await agentA.call(patchTicket, "PATCH", "/x", { params: { ticketId }, body: { expectedVersion: v, projectId, cycleId, taskId: task.body.id } });
    expect(linked.status).toBe(200);
    expect(linked.body.cycle.number).toBe(1);
    expect(documented("getTask", await staffApi.call(getTask, "GET", "/x", { params: { taskId: task.body.id } })).body.tickets).toHaveLength(1);

    const done = documented("updateTask", await staffApi.call(patchTask, "PATCH", "/x", { params: { taskId: task.body.id }, body: { expectedVersion: task.body.version, status: "done" } }));
    expect(done.body.progress).toBe(100);
    let overview = documented("getProject", await staffApi.call(getProject, "GET", "/x", { params: { projectId } }));
    expect(overview.body.cycle).toMatchObject({ stage: "qa", confirmable: "qa" });
    expect((await agentA.call(confirmStage, "POST", "/x", { params: { cycleId }, body: { stage: "release", reason: "순서 틀림" } })).status).toBe(409);
    await agentA.call(confirmStage, "POST", "/x", { params: { cycleId }, body: { stage: "qa", reason: "코드 변경 없음" } });
    overview = await agentA.call(confirmStage, "POST", "/x", { params: { cycleId }, body: { stage: "release", reason: "설정만 변경" } });
    // 주기에 티켓이 있으면 고객 안내 근거를 직접 기록할 수 없고 티켓이 모두 종료돼야 한다.
    expect(overview.body.cycle).toMatchObject({ stage: "notice", confirmable: null });
    expect((await agentA.call(completeCycle, "POST", "/x", { params: { cycleId } })).status).toBe(409);
    let tv = (await detail(agentA, ticketId)).body.version;
    tv = (await move(agentA, ticketId, { action: "start", expectedVersion: tv })).body.version;
    tv = (await move(agentA, ticketId, { action: "resolve", expectedVersion: tv, message: "반영했습니다." })).body.version;
    await move(agentA, ticketId, { action: "close", expectedVersion: tv });
    overview = await agentA.call(getProject, "GET", "/x", { params: { projectId } });
    expect(overview.body.cycle.stage).toBe("done");
    const completed = await agentA.call(completeCycle, "POST", "/x", { params: { cycleId } });
    expect(completed.body.cycle).toMatchObject({ number: 2, stage: "planning" });
    expect(completed.body.pastCycles[0].number).toBe(1);
  });

  it("완료된 주기의 티켓을 다시 열면 백로그로 옮긴다", async () => {
    const v = (await detail(agentA, ticketId)).body.version;
    const reopened = await move(agentA, ticketId, { action: "reopen", expectedVersion: v, message: "회귀 발견" });
    expect(reopened.body.status).toBe("in_progress");
    expect(reopened.body.cycle).toBeNull();
    expect(reopened.body.project.id).toBe(projectId);
  });
});

describe("알림", () => {
  it("내 알림만 보이고 읽음 처리하며, 메일 수신을 끄면 메일만 멈춘다", async () => {
    const list = await agentA.call(listNotifications, "GET", "/x?unread=true");
    expect(list.body.unreadCount).toBeGreaterThan(0);
    expect(list.body.items.every((i: { readAt: string | null }) => i.readAt === null)).toBe(true);
    expect((await agentA.call(readNotifications, "POST", "/x", { body: { all: true } })).status).toBe(204);
    expect((await agentA.call(listNotifications, "GET", "/x")).body.unreadCount).toBe(0);
    const settings = await agentA.call(getSettings, "GET", "/x");
    expect(settings.body.items.find((i: { kind: string }) => i.kind === "ticket_assigned").email).toBe(true);
    expect((await custA1.call(getSettings, "GET", "/x")).status).toBe(403);
    await agentA.call(putSettings, "PUT", "/x", { body: { items: [{ kind: "ticket_assigned", email: false }] } });
    const mailsBefore = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.toEmail, "agenta@m2.test"));
    await newTicket(custA1, "메일 끈 뒤");
    const mailsAfter = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.toEmail, "agenta@m2.test"));
    expect(mailsAfter).toHaveLength(mailsBefore.length);
    expect((await agentA.call(listNotifications, "GET", "/x?unread=true")).body.unreadCount).toBe(1);
  });

  it("조회 기준 시각 이후의 외부 접수 알림을 받은 담당자에게만 보인다", async () => {
    const baseline = await agentA.call(listNotifications, "GET", "/x");
    const internal = await newTicket(admin, "직원이 등록한 티켓");
    const external = await newTicket(custA1, "고객 포털에서 접수한 티켓");
    const route = `/x?unread=true&intakeSince=${encodeURIComponent(baseline.body.checkedAt)}`;
    const intake = await agentA.call(listNotifications, "GET", route);
    expect(intake.status).toBe(200);
    expect(intake.body.items).toMatchObject([{
      kind: "ticket_assigned", ticket: { id: external.id }, detail: { intakeChannel: "portal" },
    }]);
    expect(intake.body.items.some((item: { ticket: { id: string } }) => item.ticket.id === internal.id)).toBe(false);
    expect((await agentAll.call(listNotifications, "GET", route)).body.items).toEqual([]);
    expect((await custA1.call(listNotifications, "GET", route)).status).toBe(403);
    expect((await agentA.call(readNotifications, "POST", "/x", { body: { ids: [intake.body.items[0].id] } })).status).toBe(204);
    expect((await agentA.call(listNotifications, "GET", route)).body.items).toEqual([]);
  });
});

describe("무응답 처리와 종료 뒤 기간 (시계를 앞으로 돌린다)", () => {
  it("대기 7일이면 다시 알리고 14일이면 무응답으로 종료한다. 종료 뒤 기간이 지나면 답할 수 없다", async () => {
    // 조직 설정 확인: 다시 알림 7일, 종료 14일
    expect((await admin.call(reauth, "POST", "/x", { body: { currentPassword: PASSWORD } })).status).toBe(204);
    const bad = await admin.call(patchOrg, "PATCH", "/x", { body: { waitingReminderDays: 20, waitingCloseDays: 10 } });
    expect(bad.status).toBe(422);
    const ok = await admin.call(patchOrg, "PATCH", "/x", { body: { waitingReminderDays: 7, waitingCloseDays: 14, timezone: "Asia/Seoul" } });
    expect(ok.body).toMatchObject({ waitingReminderDays: 7, waitingCloseDays: 14, reopenRequestDays: 14 });

    const id = (await newTicket(custA1, "무응답")).id;
    let v = (await detail(agentA, id)).body.version;
    v = (await move(agentA, id, { action: "start", expectedVersion: v })).body.version;
    await move(agentA, id, { action: "wait", expectedVersion: v, message: "로그를 보내 주세요." });
    const customerApi = client({ token: tokens.customer, ip: "198.51.100.201" });

    t.advance(7 * DAY + 60_000);
    expect(await sweepWaiting(t.app)).toEqual({ reminded: 1, closed: 0 });
    expect(await sweepWaiting(t.app)).toEqual({ reminded: 0, closed: 0 });
    const reminder = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.custA1.id), eq(notifications.kind, "waiting_reminder")));
    expect(reminder).toHaveLength(1);

    t.advance(7 * DAY);
    expect(await sweepWaiting(t.app)).toEqual({ reminded: 0, closed: 1 });
    const closed = await detail(customerApi, id);
    expect(closed.body).toMatchObject({ status: "closed", closeReason: "no_response", closeReasonText: "요청자 무응답" });
    expect(closed.body.messages.at(-1).purpose).toBe("system");

    t.advance(15 * DAY);
    const late = await say(customerApi, id, { visibility: "public", body: "늦게 답합니다." });
    expect(late.body.error.code).toBe("TICKET_CLOSED");
    const [org] = await t.db.select().from(organizations).where(eq(organizations.id, orgId));
    expect(org.waitingCloseDays).toBe(14);
  });

  it("문서의 M2 경로를 모두 토큰으로 불러 봤다", () => {
    expect(OPERATIONS.filter((op) => op.since === "M2").every((op) => covered.has(op.operationId))).toBe(true);
  });
});
