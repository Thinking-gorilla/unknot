import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as operations } from "@/app/api/v1/admin/operations/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as addMessage } from "@/app/api/v1/tickets/[ticketId]/messages/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as logTime } from "@/app/api/v1/tickets/[ticketId]/time-entries/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { customers, githubInstallations, githubRepositories, githubTransfers, mailDeliveries, projects, ticketMessages, tickets, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTransfer } from "@/server/services/github";
import { deliverMail } from "@/server/services/mail";
import { localDate } from "@/server/services/ticket-ops";
import { MAIL_RETRY } from "@/server/integrations/queue";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET } from "../helpers/db";
import { fakeGitHub } from "../helpers/github";

/**
 * M5 인수 시험에서 다른 시험이 덮지 않는 AC를 끝에서 끝까지 확인한다.
 * AC별 시험 위치는 docs/인수시험.md 에 있다.
 */
const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;
const PASSWORD = "correct horse battery 9";
let n = 0;
const key = () => `ac-key-${++n}-${Date.now()}`;
const admin = client({ ip: "198.51.100.61" });
const agent = client({ ip: "198.51.100.62" });
const customer = client({ ip: "198.51.100.63" });
const u: Record<string, typeof users.$inferSelect> = {};
let orgId = 0;

type C = ReturnType<typeof client>;
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });

async function startedTicket(title: string) {
  const created = await customer.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "service_request", title, body: "확인 부탁드립니다." }, headers: { "idempotency-key": key() } });
  expect(created.status).toBe(201);
  const assigned = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: created.body.id }, body: { expectedVersion: created.body.version, assigneeId: u.agent.publicId } });
  const started = await move(agent, created.body.id, { action: "start", expectedVersion: assigned.body.version });
  expect(started.status).toBe(200);
  return started.body as { id: string; version: number };
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "인수 조직");
  orgId = org.id;
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@ac.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("customer", "customer", { customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@ac.test`, password: PASSWORD } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("AC-05 발송 장애와 공개 답변", () => {
  it("메일 발송이 끝내 실패해도 공개 답변은 저장되고, 관리자가 운영 점검에서 실패를 본다", async () => {
    const ticket = await startedTicket("메일 장애");
    const reply = await agent.call(addMessage, "POST", "/x", { params: { ticketId: ticket.id }, body: { visibility: "public", body: "설정을 바꿨습니다. 확인해 주세요." }, headers: { "idempotency-key": key() } });
    expect(reply.status).toBe(201);
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticket.id));
    const notices = (await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.ticketId, row.id))).filter((m) => m.status === "queued");
    expect(notices.length).toBeGreaterThan(0);
    const failing = { db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async () => Promise.reject(new Error("SMTP 451 일시 장애")) };
    for (const notice of notices) await expect(deliverMail(failing, notice.publicId, MAIL_RETRY.retryLimit)).rejects.toThrow();

    // 답변은 그대로 있고 고객에게 보인다.
    expect(await t.db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, row.id))).not.toHaveLength(0);
    expect(JSON.stringify((await detail(customer, ticket.id)).body.messages)).toContain("설정을 바꿨습니다");
    const view = await admin.call(operations, "GET", "/x");
    expect(view.body.mail.failed).toBe(notices.length);
    expect(view.body.mail.items[0].lastError).toContain("SMTP 451");
  });
});

describe("AC-06 경과시간과 실제 투입시간", () => {
  it("해결까지 3시간, 실제 작업 45분, 답변 대기 30분이 각각 표시된다", async () => {
    const ticket = await startedTicket("시간 측정");
    const today = localDate(t.app.now(), "Asia/Seoul");
    for (const minutes of [30, 15]) {
      expect((await agent.call(logTime, "POST", "/x", { params: { ticketId: ticket.id }, body: { workDate: today, minutes, note: "작업" } })).status).toBe(201);
    }
    t.advance(60 * 60_000);
    const waiting = await move(agent, ticket.id, { action: "wait", expectedVersion: (await detail(agent, ticket.id)).body.version, message: "로그를 보내 주세요." });
    expect(waiting.status).toBe(200);
    t.advance(30 * 60_000);
    const answered = await customer.call(addMessage, "POST", "/x", { params: { ticketId: ticket.id }, body: { visibility: "public", body: "로그 보냅니다." }, headers: { "idempotency-key": key() } });
    expect(answered.status).toBe(201);
    t.advance(90 * 60_000);
    const before = await detail(agent, ticket.id);
    expect(before.body.status).toBe("in_progress");
    const resolved = await move(agent, ticket.id, { action: "resolve", expectedVersion: before.body.version, message: "해결했습니다." });
    expect(resolved.status).toBe(200);
    const times = (await detail(agent, ticket.id)).body.times;
    expect(times.timeSpentMinutes).toBe(45);
    expect(times.waitingSeconds).toBe(30 * 60);
    expect(times.resolutionSeconds).toBeGreaterThanOrEqual(3 * 3600);
    expect(times.resolutionSeconds).toBeLessThan(3 * 3600 + 60);
  });
});

describe("AC-08 동시 이관", () => {
  it("이관 요청을 동시에 여러 번 보내도 이관과 이슈는 하나다", async () => {
    const INSTALLATION = 801;
    gh.installations.set(INSTALLATION, { accountLogin: "acme", users: ["octo"], repos: [{ repoId: 80, fullName: "acme/ac", isPrivate: true }] });
    const [installation] = await t.db.insert(githubInstallations).values({ organizationId: orgId, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.admin.id }).returning();
    const [repo] = await t.db.insert(githubRepositories).values({ organizationId: orgId, installationRef: installation.id, repoId: 80, fullName: "acme/ac", isPrivate: true, allowed: true }).returning();
    const project = await agent.call(createProject, "POST", "/x", { body: { name: "인수" } });
    await t.db.update(projects).set({ repositoryId: repo.id }).where(eq(projects.publicId, project.body.id));
    const ticket = await startedTicket("동시 이관");
    const linked = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, projectId: project.body.id } });
    const p = await agent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: linked.body.version, title: "동시 이관", summary: "확인" } });
    const replies = await Promise.all(
      Array.from({ length: 4 }, () => agent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } })),
    );
    expect(replies.every((r) => r.status === 202 || r.status === 200 || r.status === 409)).toBe(true);
    const ids = new Set(replies.filter((r) => r.status !== 409).map((r) => r.body.id));
    expect(ids.size).toBe(1);
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticket.id));
    expect(await t.db.select().from(githubTransfers).where(eq(githubTransfers.ticketId, row.id))).toHaveLength(1);
    const [only] = ids;
    expect(await processTransfer(t.app, only)).toBe("linked");
    expect(await processTransfer(t.app, only)).toBe("skipped");
    expect(gh.issues("acme/ac")).toHaveLength(1);
  });
});
