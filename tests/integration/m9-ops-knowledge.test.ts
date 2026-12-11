import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as sourceEvents } from "@/app/api/v1/admin/monitoring-sources/[sourceId]/events/route";
import { POST as rotate } from "@/app/api/v1/admin/monitoring-sources/[sourceId]/rotate-secret/route";
import { PATCH as patchSource } from "@/app/api/v1/admin/monitoring-sources/[sourceId]/route";
import { GET as listSources, POST as createSource } from "@/app/api/v1/admin/monitoring-sources/route";
import { GET as getFaq } from "@/app/api/v1/faq/[slug]/route";
import { GET as listFaq } from "@/app/api/v1/faq/route";
import { GET as getArticle, PATCH as patchArticle } from "@/app/api/v1/knowledge-articles/[articleId]/route";
import { POST as transition } from "@/app/api/v1/knowledge-articles/[articleId]/transitions/route";
import { GET as listArticles, POST as createArticle } from "@/app/api/v1/knowledge-articles/route";
import { GET as getProblem, PATCH as patchProblem } from "@/app/api/v1/problems/[problemId]/route";
import { PUT as linkTask } from "@/app/api/v1/problems/[problemId]/tasks/[taskId]/route";
import { DELETE as unlinkTicket, PUT as linkTicket } from "@/app/api/v1/problems/[problemId]/tickets/[ticketId]/route";
import { GET as listProblems, POST as createProblem } from "@/app/api/v1/problems/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { PUT as linkKnowledge } from "@/app/api/v1/tickets/[ticketId]/knowledge-links/[articleId]/route";
import { GET as ticketKnowledge } from "@/app/api/v1/tickets/[ticketId]/knowledge-links/route";
import { GET as getTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as alertHook } from "@/app/api/v1/webhooks/monitoring/[sourceId]/route";
import { customers, monitoringEvents, ticketEvents, tickets, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { monitoringSecretOf } from "@/server/services/monitoring";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
let n = 0;
const key = () => `m9-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.71" });
const agent = client({ ip: "198.51.100.72" });
const scoped = client({ ip: "198.51.100.73" });
const customer = client({ ip: "198.51.100.74" });
const u: Record<string, typeof users.$inferSelect> = {};
let customerA = "";
let projectId = "";
let sourceId = "";
let secret = "";

async function send(body: Record<string, unknown>, sign = secret, id = sourceId) {
  const raw = JSON.stringify(body);
  const response = await alertHook(
    new Request(`${APP_URL}/api/v1/webhooks/monitoring/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-unknot-signature": `sha256=${createHmac("sha256", sign).update(raw).digest("hex")}` },
      body: raw,
    }),
    { params: Promise.resolve({ sourceId: id }) },
  );
  return { status: response.status, body: response.status < 300 ? await response.json() : await response.json().catch(() => null) };
}

const alert = (eventId: string, extra: Record<string, unknown> = {}) => ({
  eventId,
  status: "firing",
  alertKey: "api-5xx",
  service: "결제",
  environment: "production",
  occurredAt: new Date(Date.now() - 60_000).toISOString(),
  title: "5xx 비율 5% 초과",
  summary: "결제 API 오류율 상승",
  severity: "critical",
  ...extra,
});

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "M9 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  customerA = a.publicId;
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m9.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("scoped", "agent");
  await make("customer", "customer", { customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [scoped, "scoped"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m9.test`, password: PASSWORD } })).status).toBe(200);
  }
  projectId = (await agent.call(createProject, "POST", "/x", { body: { name: "결제 서비스" } })).body.id;
});
afterAll(t.close);

describe("AC-14 모니터링 경보", () => {
  it("관리자만 소스를 등록하고, 인증 값은 등록·교체 때 한 번만 보인다", async () => {
    expect((await agent.call(createSource, "POST", "/x", { body: { name: "결제 경보", services: ["결제"] } })).status).toBe(403);
    expect((await admin.call(createSource, "POST", "/x", { body: { name: "결제 경보", services: [] } })).status).toBe(422);
    const created = await admin.call(createSource, "POST", "/x", { body: { name: "결제 경보", services: ["결제", "주문"], customerId: customerA, projectId } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "결제 경보", customer: { id: customerA }, project: { id: projectId }, isActive: true });
    sourceId = created.body.id;
    secret = created.body.secret;
    expect(secret).toBe(monitoringSecretOf(TEST_SECRET, sourceId, 1));
    expect((await admin.call(createSource, "POST", "/x", { body: { name: "결제 경보", services: ["결제"] } })).body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
    const listed = await admin.call(listSources, "GET", "/x");
    expect(listed.body[0]).not.toHaveProperty("secret");
  });

  it("같은 경보의 재전송은 중복 접수하지 않고, 반복 경보는 열린 장애 티켓 하나에 묶는다", async () => {
    const first = await send(alert("evt-1"));
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ outcome: "ticket_created", duplicate: false });
    const number = first.body.ticket as string;
    const again = await send(alert("evt-1"));
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...first.body, duplicate: true });

    // 동시에 온 반복 경보도 같은 티켓으로 묶인다.
    const [b, c] = await Promise.all([send(alert("evt-2")), send(alert("evt-3"))]);
    expect([b.body.outcome, c.body.outcome]).toEqual(["grouped", "grouped"]);
    expect(b.body.ticket).toBe(number);
    const other = await send(alert("evt-4", { alertKey: "db-latency" }));
    expect(other.body.outcome).toBe("ticket_created");
    expect(other.body.ticket).not.toBe(number);

    const [ticket] = await t.db.select().from(tickets).where(eq(tickets.number, Number(number.slice(4))));
    expect(ticket).toMatchObject({ type: "incident", channel: "monitoring", requesterContact: "none" });
    expect(ticket.title).toBe("[결제/production] 5xx 비율 5% 초과");
    const repeats = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, ticket.id), eq(ticketEvents.kind, "monitoring_alert")));
    expect(repeats).toHaveLength(2);

    const resolved = await send(alert("evt-5", { status: "resolved", occurredAt: new Date().toISOString() }));
    expect(resolved.body).toMatchObject({ outcome: "resolved", ticket: number });
    const stale = await send(alert("evt-6", { status: "resolved", alertKey: "unknown" }));
    expect(stale.body).toMatchObject({ outcome: "ignored", ticket: null });
    // 요청자가 없는 접수라 고객은 참여자가 아니다. 직원 타임라인에는 반복·해소 이력이 남는다.
    expect((await customer.call(getTicket, "GET", "/x", { params: { ticketId: ticket.publicId } })).status).toBe(404);
    const detail = await agent.call(getTicket, "GET", "/x", { params: { ticketId: ticket.publicId } });
    expect(detail.body.timeline.filter((e: { kind: string }) => e.kind.startsWith("monitoring")).map((e: { kind: string }) => e.kind)).toEqual([
      "monitoring_alert",
      "monitoring_alert",
      "monitoring_resolved",
    ]);
  });

  it("서명·범위·시각이 틀리면 저장하지 않고, 해결된 티켓의 같은 경보는 새 장애다", async () => {
    expect((await send(alert("bad-1"), "wrong-secret")).status).toBe(401);
    expect((await send(alert("bad-2", { service: "회원" }))).status).toBe(422);
    expect((await send(alert("bad-3", { occurredAt: new Date(Date.now() + 3_600_000).toISOString() }))).status).toBe(422);
    expect((await send({ eventId: "x" })).status).toBe(400);
    expect(await t.db.select().from(monitoringEvents).where(eq(monitoringEvents.externalId, "bad-1"))).toHaveLength(0);

    const [first] = await t.db.select().from(monitoringEvents).where(eq(monitoringEvents.externalId, "evt-1"));
    const ticketNo = (await send(alert("evt-1"))).body.ticket as string;
    await t.db.update(tickets).set({ status: "resolved", resolvedAt: new Date() }).where(eq(tickets.number, Number(ticketNo.slice(4))));
    const fresh = await send(alert("evt-7"));
    expect(fresh.body.outcome).toBe("ticket_created");
    expect(fresh.body.ticket).not.toBe(ticketNo);
    expect(first.outcome).toBe("ticket_created");

    const rotated = await admin.call(rotate, "POST", "/x", { params: { sourceId } });
    expect((await send(alert("evt-8"))).status).toBe(401);
    secret = rotated.body.secret;
    expect((await send(alert("evt-8"))).status).toBe(202);
    const events = await admin.call(sourceEvents, "GET", "/x", { params: { sourceId } });
    expect(events.body.items[0]).toMatchObject({ eventId: "evt-8", outcome: "grouped" });
    const listed = (await admin.call(listSources, "GET", "/x")).body[0];
    expect(listed).toMatchObject({ lastResult: "accepted", counts: { openTickets: 2 } });

    const off = await admin.call(patchSource, "PATCH", "/x", { params: { sourceId }, body: { expectedVersion: listed.version, isActive: false } });
    expect(off.body.isActive).toBe(false);
    expect((await send(alert("evt-9"))).status).toBe(404);
  });
});

describe("AC-14 문제 기록", () => {
  let problemId = "";
  let incident = "";

  it("문제를 등록하고 원인·상태를 고치며 장애 티켓과 재발 방지 작업을 연결한다", async () => {
    expect((await customer.call(createProblem, "POST", "/x", { body: { title: "x", service: "결제", symptom: "x" } })).status).toBe(403);
    expect((await agent.call(createProblem, "POST", "/x", { body: { title: "결제 5xx 반복", service: "결제" } })).status).toBe(422);
    const created = await agent.call(createProblem, "POST", "/x", { body: { title: "결제 5xx 반복", service: "결제", symptom: "매일 새벽 5xx 급증" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ number: "PRB-1", status: "pending", tickets: [], tasks: [], owner: null });
    problemId = created.body.id;

    const bad = await agent.call(patchProblem, "PATCH", "/x", { params: { problemId }, body: { expectedVersion: 1, status: "known_error" } });
    expect(bad.body.error.fields).toEqual([{ field: "cause", code: "REQUIRED" }]);
    expect((await agent.call(patchProblem, "PATCH", "/x", { params: { problemId }, body: { expectedVersion: 1, ownerId: u.customer.publicId } })).status).toBe(422);
    const known = await agent.call(patchProblem, "PATCH", "/x", {
      params: { problemId },
      body: { expectedVersion: 1, status: "known_error", cause: "배치 작업이 커넥션 풀을 고갈", ownerId: u.agent.publicId },
    });
    expect(known.body).toMatchObject({ status: "known_error", owner: { name: "agent" }, version: 2 });
    expect((await agent.call(patchProblem, "PATCH", "/x", { params: { problemId }, body: { expectedVersion: 1, title: "x" } })).status).toBe(409);

    const [row] = await t.db.select().from(tickets).where(eq(tickets.channel, "monitoring"));
    incident = row.publicId;
    const linked = await agent.call(linkTicket, "PUT", "/x", { params: { problemId, ticketId: incident } });
    expect(linked.body.tickets).toEqual([expect.objectContaining({ id: incident, channel: "monitoring" })]);
    expect((await agent.call(linkTicket, "PUT", "/x", { params: { problemId, ticketId: incident } })).body.tickets).toHaveLength(1);
    const task = await agent.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "커넥션 풀 분리" }, headers: { "idempotency-key": key() } });
    const withTask = await agent.call(linkTask, "PUT", "/x", { params: { problemId, taskId: task.body.id } });
    expect(withTask.body.tasks).toEqual([expect.objectContaining({ id: task.body.id, projectId, title: "커넥션 풀 분리", status: "todo" })]);

    // 새로 열어도 저장된 값이 그대로다.
    const reopened = await agent.call(getProblem, "GET", "/x", { params: { problemId } });
    expect(reopened.body).toMatchObject({ cause: "배치 작업이 커넥션 풀을 고갈", ticketCount: 1, taskCount: 1, hiddenTickets: 0 });
    const events = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, row.id), eq(ticketEvents.kind, "problem_linked")));
    expect(events).toHaveLength(1);
    const list = await agent.call(listProblems, "GET", "/api/v1/problems?q=PRB-1&status=known_error");
    expect(list.body.items.map((i: { number: string }) => i.number)).toEqual(["PRB-1"]);
    expect((await agent.call(listProblems, "GET", "/api/v1/problems?status=resolved")).body.items).toHaveLength(0);
  });

  it("문제와 원본 티켓의 열람 권한은 따로 확인한다", async () => {
    // 고객사 범위가 없는 담당자는 문제는 보지만 범위 밖 티켓은 수로만 안다.
    const seen = await scoped.call(getProblem, "GET", "/x", { params: { problemId } });
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ tickets: [], hiddenTickets: 1, ticketCount: 1 });
    expect((await scoped.call(unlinkTicket, "DELETE", "/x", { params: { problemId, ticketId: incident } })).status).toBe(404);
    expect((await scoped.call(getTicket, "GET", "/x", { params: { ticketId: incident } })).status).toBe(404);
    expect((await customer.call(getProblem, "GET", "/x", { params: { problemId } })).status).toBe(403);
    const unlinked = await agent.call(unlinkTicket, "DELETE", "/x", { params: { problemId, ticketId: incident } });
    expect(unlinked.body.ticketCount).toBe(0);
  });
});

describe("AC-15 FAQ·지식 문서", () => {
  let faqId = "";
  let internalId = "";
  let ticketId = "";
  const move = (id: string, action: string, version: number, c = admin) => c.call(transition, "POST", "/x", { params: { articleId: id }, body: { action, expectedVersion: version } });

  it("초안 → 검토 중 → 게시, 승인은 관리자만 하고 공개 범위를 확인한다", async () => {
    const faq = await agent.call(createArticle, "POST", "/x", { body: { title: "비밀번호 재설정", body: "로그인 화면에서 비밀번호 찾기를 누르세요.", audience: "public", slug: "reset-password" } });
    expect(faq.status).toBe(201);
    expect(faq.body).toMatchObject({ status: "draft", can: ["edit", "submit"] });
    faqId = faq.body.id;
    const internal = await agent.call(createArticle, "POST", "/x", { body: { title: "인증 장애 절차", body: "TKT-1 참고. /ops/tickets 에서 확인", audience: "internal" } });
    internalId = internal.body.id;
    expect(internal.body.slug).toMatch(/^kb-[0-9a-f]{8}$/);
    expect((await agent.call(createArticle, "POST", "/x", { body: { title: "x", body: "y", audience: "public", slug: "reset-password" } })).status).toBe(422);

    expect((await move(faqId, "publish", 1)).status).toBe(409);
    const submitted = await move(faqId, "submit", 1, agent);
    expect(submitted.body.status).toBe("in_review");
    expect((await move(faqId, "publish", 2, agent)).status).toBe(403);
    const published = await move(faqId, "publish", 2);
    expect(published.body).toMatchObject({ status: "published", published: { by: { name: "admin" } } });

    // 내부 링크가 들어간 공개 문서는 게시할 수 없다.
    const leaky = await agent.call(createArticle, "POST", "/x", { body: { title: "장애 안내", body: "TKT-12 처리 결과를 참고하세요", audience: "public" } });
    await move(leaky.body.id, "submit", 1, agent);
    expect((await move(leaky.body.id, "publish", 2)).body.error.fields).toEqual([{ field: "body", code: "NOT_ALLOWED" }]);
    // 내부 문서는 그대로 게시한다.
    await move(internalId, "submit", 1, agent);
    expect((await move(internalId, "publish", 2)).body.status).toBe("published");
  });

  it("고객은 게시된 공개 FAQ만 열고, 초안·검토 중·내부 문서와 관리 동작에는 접근할 수 없다", async () => {
    const faqs = await customer.call(listFaq, "GET", "/api/v1/faq");
    expect(faqs.body.items.map((i: { slug: string }) => i.slug)).toEqual(["reset-password"]);
    expect((await customer.call(getFaq, "GET", "/x", { params: { slug: "reset-password" } })).body.title).toBe("비밀번호 재설정");
    const internal = await agent.call(getArticle, "GET", "/x", { params: { articleId: internalId } });
    expect((await customer.call(getFaq, "GET", "/x", { params: { slug: internal.body.slug } })).status).toBe(404);
    expect((await customer.call(listArticles, "GET", "/x")).status).toBe(403);
    expect((await customer.call(getArticle, "GET", "/x", { params: { articleId: faqId } })).status).toBe(403);
    expect((await customer.call(createArticle, "POST", "/x", { body: { title: "x", body: "y", audience: "public" } })).status).toBe(403);
    expect((await customer.call(transition, "POST", "/x", { params: { articleId: faqId }, body: { action: "unpublish", expectedVersion: 3 } })).status).toBe(403);
  });

  it("티켓 연결로 내부 문서가 고객에게 열리지 않는다", async () => {
    const created = await customer.call(createTicket, "POST", "/api/v1/tickets", {
      body: { type: "service_request", title: "로그인이 안 됩니다", body: "비밀번호가 기억나지 않아요." },
      headers: { "idempotency-key": key() },
    });
    ticketId = created.body.id;
    expect((await agent.call(linkKnowledge, "PUT", "/x", { params: { ticketId, articleId: faqId } })).status).toBe(200);
    const both = await agent.call(linkKnowledge, "PUT", "/x", { params: { ticketId, articleId: internalId } });
    expect(both.body.map((l: { audience: string }) => l.audience)).toEqual(["public", "internal"]);
    expect((await customer.call(linkKnowledge, "PUT", "/x", { params: { ticketId, articleId: faqId } })).status).toBe(403);
    const mine = await customer.call(ticketKnowledge, "GET", "/x", { params: { ticketId } });
    expect(mine.body).toEqual([{ slug: "reset-password", title: "비밀번호 재설정" }]);
    expect((await customer.call(getArticle, "GET", "/x", { params: { articleId: internalId } })).status).toBe(403);
    expect((await scoped.call(linkKnowledge, "PUT", "/x", { params: { ticketId, articleId: faqId } })).status).toBe(404);
  });

  it("게시된 문서를 고치면 다시 승인할 때까지 공개 목록에서 빠진다", async () => {
    const current = await agent.call(getArticle, "GET", "/x", { params: { articleId: faqId } });
    const edited = await agent.call(patchArticle, "PATCH", "/x", { params: { articleId: faqId }, body: { expectedVersion: current.body.version, body: "비밀번호 찾기 → 메일의 링크를 여세요." } });
    expect(edited.body.status).toBe("draft");
    expect((await customer.call(listFaq, "GET", "/api/v1/faq")).body.items).toHaveLength(0);
    expect((await customer.call(getFaq, "GET", "/x", { params: { slug: "reset-password" } })).status).toBe(404);
    expect((await customer.call(ticketKnowledge, "GET", "/x", { params: { ticketId } })).body).toEqual([]);
    await move(faqId, "submit", edited.body.version, agent);
    await move(faqId, "publish", edited.body.version + 1);
    expect((await customer.call(getFaq, "GET", "/x", { params: { slug: "reset-password" } })).body.body).toContain("메일의 링크");
    const drafts = await agent.call(listArticles, "GET", "/api/v1/knowledge-articles?status=published&audience=public");
    expect(drafts.body.items.map((i: { slug: string }) => i.slug)).toEqual(["reset-password"]);
    expect(drafts.body.items[0]).not.toHaveProperty("body");
  });
});
