import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as operations } from "@/app/api/v1/admin/operations/route";
import { POST as retryMail } from "@/app/api/v1/admin/mail-deliveries/[deliveryId]/retry/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { GET as queueSummary } from "@/app/api/v1/queue-summary/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as decide } from "@/app/api/v1/tickets/[ticketId]/triage/decisions/route";
import { GET as getTriage } from "@/app/api/v1/tickets/[ticketId]/triage/route";
import { POST as rerun } from "@/app/api/v1/tickets/[ticketId]/triage/runs/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import {
  auditLogs,
  customers,
  githubInstallations,
  githubRepositories,
  mailDeliveries,
  projects,
  teams,
  ticketEvents,
  tickets,
  triageDecisions,
  triageRuns,
  type users,
} from "@/server/db/schema";
import { AiError, redact, type TriageInput, type TriageModel, type TriageResult } from "@/server/integrations/ai";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTriage } from "@/server/services/ai-triage";
import { processTransfer } from "@/server/services/github";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;

/** 가짜 AI. 받은 입력을 남기고, mode 에 따라 답하거나 실패한다. */
const ai = {
  inputs: [] as TriageInput[],
  mode: "ok" as "ok" | "temporary" | "fail",
  answer: { type: "incident", teamKey: "team_2", confidence: 0.82, rationale: "결제 장애로 보입니다." } as TriageResult,
};
const model: TriageModel = {
  model: "fake-small",
  async recommend(input) {
    ai.inputs.push(input);
    if (ai.mode === "temporary") throw new AiError(true, "AI 제공자 일시 오류: RateLimitError");
    if (ai.mode === "fail") throw new AiError(false, "AI 제공자가 요청을 거절했습니다.");
    return ai.answer;
  },
};
t.app.ai = model;

const PASSWORD = "correct horse battery 9";
let n = 0;
const key = () => `m5-key-${++n}-${Date.now()}`;
const admin = client({ ip: "198.51.100.51" });
const agent = client({ ip: "198.51.100.52" });
const onCustomer = client({ ip: "198.51.100.53" });
const offCustomer = client({ ip: "198.51.100.54" });
const u: Record<string, typeof users.$inferSelect> = {};
const team: Record<string, string> = {};
let orgId = 0;

type C = ReturnType<typeof client>;
const triageOf = (c: C, id: string) => c.call(getTriage, "GET", "/x", { params: { ticketId: id } });

async function submit(c: C, title: string, body = "결제 화면에서 오류가 납니다.") {
  const created = await c.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "service_request", title, body }, headers: { "idempotency-key": key() } });
  expect(created.status).toBe(201);
  return created.body as { id: string; version: number };
}
const runsOf = async (publicId: string) => {
  const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, publicId));
  return t.db.select().from(triageRuns).where(eq(triageRuns.ticketId, ticket.id)).orderBy(triageRuns.id);
};

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  orgId = org.id;
  const [on] = await t.db.insert(customers).values({ organizationId: org.id, name: "켠 고객", aiTriageEnabled: true }).returning();
  const [off] = await t.db.insert(customers).values({ organizationId: org.id, name: "끈 고객" }).returning();
  for (const name of ["서비스 데스크", "결제 개발팀"]) {
    const [row] = await t.db.insert(teams).values({ organizationId: org.id, name }).returning();
    team[name] = row.publicId;
  }
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m5.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("onCustomer", "customer", { customerId: on.id });
  await make("offCustomer", "customer", { customerId: off.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [onCustomer, "onCustomer"], [offCustomer, "offCustomer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m5.test`, password: PASSWORD } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("보내기 전 가림", () => {
  it("이메일·전화·주민번호·카드번호·비밀 값을 자리표시로 바꾸고 건수만 센다", () => {
    const { text, counts } = redact(
      "연락처 kim@example.com, 010-1234-5678, 02 345 6789. 주민 900101-1234567 카드 4111 1111 1111 1111\nAuthorization: Bearer abcdefgh12345678 password=hunter2 api_key: sk-123",
    );
    expect(text).not.toMatch(/kim@|1234-5678|345 6789|1234567|4111|abcdefgh|hunter2|sk-123/);
    expect(text).toContain("[email]");
    expect(text).toContain("Bearer [secret]");
    expect(counts).toEqual({ email: 1, phone: 2, rrn: 1, card: 1, secret: 3 });
  });
});

describe("AI 분류 추천", () => {
  it("켠 고객사의 접수는 자동 추천을 넣고, 워커가 가린 내용과 팀 목록만 보내 추천을 남긴다. 티켓은 바뀌지 않는다", async () => {
    const ticket = await submit(onCustomer, "결제 오류", "결제가 안 됩니다. 연락처 010-9876-5432, lee@shop.test");
    const [run] = await runsOf(ticket.id);
    expect(run).toMatchObject({ status: "queued", runKey: "auto", requestedBy: null });
    expect(await processTriage(t.app, run.publicId)).toBe("succeeded");
    const input = ai.inputs.at(-1)!;
    expect(input.body).not.toMatch(/9876|lee@/);
    expect(input.body).toContain("[phone]");
    expect(JSON.stringify(input)).not.toContain("onCustomer");
    expect(input.teams.map((x) => x.name)).toEqual(["서비스 데스크", "결제 개발팀"]);
    const view = await triageOf(agent, ticket.id);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      enabled: true,
      current: { type: "service_request", team: null },
      runs: [{ status: "succeeded", model: "fake-small", redactions: { email: 1, phone: 1 }, recommendation: { type: "incident", team: { name: "결제 개발팀" }, confidence: 0.82 } }],
      decisions: [],
    });
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: ticket.id } })).body.type).toBe("service_request");
    // 고객은 추천을 볼 수 없다.
    expect((await triageOf(onCustomer, ticket.id)).status).toBe(403);
    // 끝난 실행은 다시 처리하지 않는다.
    expect(await processTriage(t.app, run.publicId)).toBe("skipped");
  });

  it("끈 고객사는 추천을 넣지 않고 다시 추천도 거절한다", async () => {
    const ticket = await submit(offCustomer, "문의");
    expect(await runsOf(ticket.id)).toHaveLength(0);
    expect((await triageOf(agent, ticket.id)).body.enabled).toBe(false);
    const denied = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": key() } });
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe("AI_TRIAGE_DISABLED");
  });

  it("다시 추천은 새 실행이면 202, 같은 키나 진행 중인 실행이 있으면 200과 그 실행이다", async () => {
    const ticket = await submit(onCustomer, "다시 추천");
    const [auto] = await runsOf(ticket.id);
    // 자동 실행이 대기 중이면 그것을 돌려준다.
    const pending = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": key() } });
    expect(pending.status).toBe(200);
    expect(pending.body.id).toBe(auto.publicId);
    await processTriage(t.app, auto.publicId);
    const k = key();
    const first = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": k } });
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ status: "queued", requestedBy: { name: "agent" } });
    const again = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": k } });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await runsOf(ticket.id)).toHaveLength(2);
  });

  it("일시 오류는 마지막 시도 전까지 대기로 돌려 다시 시도하고, 마지막이면 실패로 남긴다. 접수는 그대로다", async () => {
    const ticket = await submit(onCustomer, "일시 오류");
    const [run] = await runsOf(ticket.id);
    ai.mode = "temporary";
    await expect(processTriage(t.app, run.publicId, false)).rejects.toThrow(AiError);
    expect((await runsOf(ticket.id))[0]).toMatchObject({ status: "queued", attempts: 1 });
    expect(await processTriage(t.app, run.publicId, true)).toBe("failed");
    ai.mode = "ok";
    const [failed] = await runsOf(ticket.id);
    expect(failed).toMatchObject({ status: "failed", attempts: 2, error: "AI 제공자 일시 오류: RateLimitError" });
    expect(failed.finishedAt).not.toBeNull();
    const view = await triageOf(agent, ticket.id);
    expect(view.body.runs[0]).toMatchObject({ status: "failed", recommendation: null });
  });
});

describe("분류 결정", () => {
  let ticket = { id: "", version: 0 };
  let runId = "";

  beforeAll(async () => {
    ticket = await submit(onCustomer, "결정 대상");
    const [run] = await runsOf(ticket.id);
    await processTriage(t.app, run.publicId);
    runId = run.publicId;
    ticket.version = (await agent.call(getTicket, "GET", "/x", { params: { ticketId: ticket.id } })).body.version;
  });

  it("입력 오류: 사유 누락, 수락에 값 지정, 수정에 값 없음, 버전 충돌", async () => {
    const call = (body: object) => agent.call(decide, "POST", "/x", { params: { ticketId: ticket.id }, body });
    expect((await call({ expectedVersion: ticket.version, action: "accept", runId, reason: "" })).body.error.fields).toEqual([{ field: "reason", code: "REQUIRED" }]);
    expect((await call({ expectedVersion: ticket.version, action: "accept", runId, type: "bug", reason: "x" })).body.error.fields).toEqual([{ field: "type", code: "NOT_ALLOWED" }]);
    expect((await call({ expectedVersion: ticket.version, action: "modify", reason: "x" })).body.error.fields).toEqual([{ field: "type", code: "REQUIRED" }]);
    expect((await call({ expectedVersion: ticket.version + 5, action: "accept", runId, reason: "추천이 맞음" })).status).toBe(409);
  });

  it("수락하면 추천 유형·팀으로 바뀌고, 결정·이력·감사가 같은 트랜잭션에 남는다", async () => {
    const accepted = await agent.call(decide, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, action: "accept", runId, reason: "결제 장애가 맞습니다" } });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ type: "incident", team: { id: team["결제 개발팀"] } });
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticket.id));
    const kinds = (await t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, row.id))).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["classified", "assigned"]));
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, "ticket.triage_decided"), eq(auditLogs.targetId, ticket.id)));
    expect(audit.reason).toBe("결제 장애가 맞습니다");
    const view = await triageOf(agent, ticket.id);
    expect(view.body.decisions[0]).toMatchObject({
      action: "accept",
      runId,
      before: { type: "service_request", team: null },
      after: { type: "incident", team: { name: "결제 개발팀" } },
      decidedBy: { name: "agent" },
    });
    ticket.version = accepted.body.version;
  });

  it("다시 추천해도 담당자 결정은 유지되고, 수정은 고친 값과 사유로 남는다. 실패한 추천은 수락할 수 없다", async () => {
    ai.answer = { type: "bug", teamKey: null, confidence: 0.4, rationale: "버그일 수 있음" };
    const re = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": key() } });
    await processTriage(t.app, re.body.id);
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: ticket.id } })).body.type).toBe("incident");
    const modified = await agent.call(decide, "POST", "/x", {
      params: { ticketId: ticket.id },
      body: { expectedVersion: ticket.version, action: "modify", runId: re.body.id, teamId: team["서비스 데스크"], reason: "1차 확인은 데스크에서" },
    });
    expect(modified.status).toBe(200);
    expect(modified.body).toMatchObject({ type: "incident", team: { id: team["서비스 데스크"] } });
    expect(await t.db.select().from(triageDecisions)).toHaveLength(2);

    ai.mode = "fail";
    const bad = await agent.call(rerun, "POST", "/x", { params: { ticketId: ticket.id }, headers: { "idempotency-key": key() } });
    expect(await processTriage(t.app, bad.body.id)).toBe("failed");
    ai.mode = "ok";
    const refused = await agent.call(decide, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: modified.body.version, action: "accept", runId: bad.body.id, reason: "x" } });
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields).toEqual([{ field: "runId", code: "NOT_ALLOWED" }]);
  });
});

describe("운영 점검", () => {
  let transferTicket = "";
  let failedMail = "";

  beforeAll(async () => {
    // 이관이 거절돼 확인이 필요한 티켓.
    const INSTALLATION = 501;
    gh.installations.set(INSTALLATION, { accountLogin: "acme", users: ["octo"], repos: [{ repoId: 50, fullName: "acme/pay", isPrivate: true }] });
    const [installation] = await t.db.insert(githubInstallations).values({ organizationId: orgId, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.admin.id }).returning();
    const [repo] = await t.db.insert(githubRepositories).values({ organizationId: orgId, installationRef: installation.id, repoId: 50, fullName: "acme/pay", isPrivate: true, allowed: true }).returning();
    const project = await agent.call(createProject, "POST", "/x", { body: { name: "결제" } });
    await t.db.update(projects).set({ repositoryId: repo.id }).where(eq(projects.publicId, project.body.id));
    const ticket = await submit(offCustomer, "이관 거절");
    const patched = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, projectId: project.body.id } });
    const p = await agent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: patched.body.version, title: "이관 거절", summary: "확인" } });
    const r = await agent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
    gh.state.createMode = "reject";
    await processTransfer(t.app, r.body.id);
    gh.state.createMode = "ok";
    transferTicket = ticket.id;
    // 실패한 메일과, 허용이 풀린 저장소.
    const [mail] = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.organizationId, orgId)).limit(1);
    await t.db.update(mailDeliveries).set({ status: "failed", lastError: "SMTP 550" }).where(eq(mailDeliveries.id, mail.id));
    failedMail = mail.publicId;
    await t.db.update(githubRepositories).set({ allowed: false }).where(eq(githubRepositories.id, repo.id));
  });

  it("이관 확인 필요 티켓은 목록 거르기와 운영 현황 숫자가 같다", async () => {
    const list = await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&open=true&transfer=attention");
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([transferTicket]);
    expect((await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&transfer=other")).status).toBe(422);
    const summary = await agent.call(queueSummary, "GET", "/api/v1/queue-summary");
    expect(summary.body.blocked.transfers).toBe(1);
    expect(summary.body.links.transfers).toContain("transfer=attention");
  });

  it("관리자는 메일·이관·AI 실패와 권한 문제를 한 화면에서 보고, 실패한 메일을 다시 보낸다", async () => {
    expect((await agent.call(operations, "GET", "/x")).status).toBe(403);
    const view = await admin.call(operations, "GET", "/x");
    expect(view.status).toBe(200);
    expect(view.body.worker).toEqual({ lastSeenAt: null, healthy: false });
    expect(view.body.mail).toMatchObject({ failed: 1, items: [{ id: failedMail, lastError: "SMTP 550" }] });
    expect(view.body.transfers.attention).toBe(1);
    expect(view.body.transfers.items[0]).toMatchObject({ ticket: { id: transferTicket }, errorKind: "rejected" });
    expect(view.body.triage.failed24h).toBe(2);
    expect(view.body.permissions.items).toEqual([{ kind: "repository_unusable", project: { id: expect.any(String), name: "결제" }, repository: "acme/pay", reason: "운영 설정에서 허용하지 않은 저장소입니다." }]);

    const retried = await admin.call(retryMail, "POST", "/x", { params: { deliveryId: failedMail } });
    expect(retried.status).toBe(200);
    expect(retried.body.status).toBe("queued");
    expect((await admin.call(retryMail, "POST", "/x", { params: { deliveryId: failedMail } })).status).toBe(409);
    expect((await admin.call(operations, "GET", "/x")).body.mail.failed).toBe(0);
  });
});
