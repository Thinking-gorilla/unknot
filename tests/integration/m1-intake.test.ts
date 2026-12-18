import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as createInvitation } from "@/app/api/v1/admin/invitations/route";
import { POST as createProject } from "@/app/api/v1/admin/projects/route";
import { PUT as putWidget } from "@/app/api/v1/admin/projects/[id]/widget/route";
import { POST as createForm } from "@/app/api/v1/admin/request-forms/route";
import { POST as createServiceAccount } from "@/app/api/v1/admin/service-accounts/route";
import { POST as createServiceToken } from "@/app/api/v1/admin/service-accounts/[userId]/tokens/route";
import { PATCH as patchUser } from "@/app/api/v1/admin/users/[userId]/route";
import { GET as listAudit } from "@/app/api/v1/admin/audit-logs/route";
import { GET as getAttachment } from "@/app/api/v1/attachments/[attachmentId]/route";
import { POST as createPersonalToken } from "@/app/api/v1/auth/api-tokens/route";
import { POST as acceptInvitation } from "@/app/api/v1/auth/invitations/accept/route";
import { POST as lookupInvitation } from "@/app/api/v1/auth/invitations/lookup/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getForm } from "@/app/api/v1/public/forms/[slug]/route";
import { POST as submitForm } from "@/app/api/v1/public/forms/[slug]/submissions/route";
import { POST as publicUpload } from "@/app/api/v1/public/forms/[slug]/uploads/route";
import { GET as widgetConfig, OPTIONS as widgetPreflight } from "@/app/api/v1/public/widgets/[key]/route";
import { POST as submitWidget } from "@/app/api/v1/public/widgets/[key]/submissions/route";
import { GET as ticketOptions } from "@/app/api/v1/ticket-options/route";
import { GET as getTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as createUpload } from "@/app/api/v1/uploads/route";
import { apiTokens, auditLogs, customers, invitations, mailDeliveries, securityEvents, tickets, uploads, users } from "@/server/db/schema";
import { derivedToken, sha256 } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb, TEST_SECRET } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const key = () => `key-${Math.random().toString(36).slice(2)}-${Date.now()}`;

const admin = client({ ip: "203.0.113.1" });
const agent = client({ ip: "203.0.113.2" });
const custA = client({ ip: "203.0.113.3" });
const custA2 = client({ ip: "203.0.113.4" });
const adminA = client({ ip: "203.0.113.5" });
const custB = client({ ip: "203.0.113.6" });
const ids: Record<string, string> = {};

async function signIn(c: ReturnType<typeof client>, email: string) {
  const reply = await c.call(login, "POST", "/api/v1/auth/login", { body: { email, password: PASSWORD } });
  expect(reply.status).toBe(200);
}

/** 관리자가 초대하고, 받은 사람이 링크로 계정을 만든다. */
async function invite(c: ReturnType<typeof client>, email: string, name: string, role: string, customerId?: string) {
  const created = await admin.call(createInvitation, "POST", "/api/v1/admin/invitations", { body: { email, role, customerId } });
  expect(created.status).toBe(201);
  const [row] = await t.db.select().from(invitations).orderBy(desc(invitations.id)).limit(1);
  const token = derivedToken(TEST_SECRET, "invitation", row.tokenNonce);
  const accepted = await c.call(acceptInvitation, "POST", "/api/v1/auth/invitations/accept", { body: { token, name, password: PASSWORD } });
  expect(accepted.status).toBe(201);
  return { token, accepted };
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@ops.test", name: "관리자", password: PASSWORD, role: "admin" });
  const [a, b] = await t.db
    .insert(customers)
    .values([
      { organizationId: org.id, name: "고객 A" },
      { organizationId: org.id, name: "고객 B" },
    ])
    .returning();
  ids.customerA = a.publicId;
  ids.customerB = b.publicId;
  await signIn(admin, "admin@ops.test");
});
afterAll(t.close);

describe("초대", () => {
  it("초대를 수락하면 계정이 생기고, 링크는 한 번만 쓸 수 있다", async () => {
    const { token, accepted } = await invite(custA, "a1@customer-a.test", "가 고객", "customer", ids.customerA);
    expect(accepted.body).toMatchObject({ status: "signed_in", user: { role: "customer", customer: { name: "고객 A" } }, home: "/portal/tickets" });
    const again = await client().call(lookupInvitation, "POST", "/api/v1/auth/invitations/lookup", { body: { token } });
    expect(again.status).toBe(422);
    const [delivery] = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.toEmail, "a1@customer-a.test"));
    expect(delivery.kind).toBe("invitation");
  });

  it("나머지 계정을 초대한다. 고객 역할에는 고객사가 필요하고, 같은 주소는 두 번 초대할 수 없다", async () => {
    await invite(custA2, "a2@customer-a.test", "나 고객", "customer", ids.customerA);
    await invite(adminA, "boss@customer-a.test", "가 관리자", "customer_admin", ids.customerA);
    await invite(custB, "b1@customer-b.test", "다 고객", "customer", ids.customerB);
    const agentInvite = await invite(agent, "agent@ops.test", "담당자", "agent");
    expect(agentInvite.accepted.body.home).toBe("/ops/tickets");
    const noCustomer = await admin.call(createInvitation, "POST", "/api/v1/admin/invitations", { body: { email: "x@customer-a.test", role: "customer" } });
    expect(noCustomer.body.error.fields).toEqual([{ field: "customerId", code: "REQUIRED" }]);
    const dup = await admin.call(createInvitation, "POST", "/api/v1/admin/invitations", { body: { email: "A1@customer-a.test", role: "customer", customerId: ids.customerA } });
    expect(dup.body.error.fields).toEqual([{ field: "email", code: "DUPLICATE" }]);
  });

  it("고객은 관리 API를 부를 수 없다", async () => {
    const denied = await custA.call(createInvitation, "POST", "/api/v1/admin/invitations", { body: { email: "y@customer-a.test", role: "customer", customerId: ids.customerA } });
    expect(denied.status).toBe(403);
  });
});

describe("포털 접수와 조회 범위", () => {
  const body = { type: "bug", title: "저장이 안 됩니다", body: "저장 단추를 누르면 오류가 납니다.", reproSteps: "1. 연다 2. 저장" };

  it("같은 제출 키로 두 번 보내도 티켓은 하나다", async () => {
    const k = key();
    const first = await custA.call(createTicket, "POST", "/api/v1/tickets", { body, headers: { "idempotency-key": k } });
    const second = await custA.call(createTicket, "POST", "/api/v1/tickets", { body, headers: { "idempotency-key": k } });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(first.body).toMatchObject({ number: "TKT-1", status: "new", customer: { name: "고객 A" }, requester: { isMe: true } });
    expect(first.body.replyEmail).toBeUndefined();
    ids.ticketA = first.body.id;
    const other = await custA.call(createTicket, "POST", "/api/v1/tickets", { body: { ...body, title: "다른 제목" }, headers: { "idempotency-key": k } });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(await t.db.select().from(tickets)).toHaveLength(1);
  });

  it("동시에 같은 키로 보내도 하나만 만든다", async () => {
    const k = key();
    const replies = await Promise.all(
      [1, 2, 3, 4].map(() => custA2.call(createTicket, "POST", "/api/v1/tickets", { body, headers: { "idempotency-key": k } })),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1);
    ids.ticketA2 = replies[0].body.id;
  });

  it("유형에 맞지 않는 칸과 제출 키 없는 요청을 거절한다", async () => {
    const wrong = await custA.call(createTicket, "POST", "/api/v1/tickets", { body: { ...body, type: "incident" }, headers: { "idempotency-key": key() } });
    expect(wrong.body.error.fields).toEqual([{ field: "reproSteps", code: "NOT_ALLOWED" }]);
    expect((await custA.call(createTicket, "POST", "/api/v1/tickets", { body })).status).toBe(400);
    const picked = await custA.call(createTicket, "POST", "/api/v1/tickets", { body: { ...body, customerId: ids.customerB }, headers: { "idempotency-key": key() } });
    expect(picked.status).toBe(422);
  });

  it("고객은 자기가 참여한 티켓만 보고, 다른 고객사와 같은 고객사 동료의 티켓은 없는 것으로 보인다", async () => {
    const mine = await custA.call(listTickets, "GET", "/api/v1/tickets");
    expect(mine.body.items.map((i: { id: string }) => i.id)).toEqual([ids.ticketA]);
    const colleague = await custA.call(getTicket, "GET", `/api/v1/tickets/${ids.ticketA2}`, { params: { ticketId: ids.ticketA2 } });
    const otherCompany = await custB.call(getTicket, "GET", `/api/v1/tickets/${ids.ticketA}`, { params: { ticketId: ids.ticketA } });
    const missing = await custB.call(getTicket, "GET", "/api/v1/tickets/x", { params: { ticketId: "5f0c7f4e-0000-4000-8000-000000000000" } });
    for (const reply of [colleague, otherCompany]) {
      expect(reply.status).toBe(404);
      expect({ ...reply.body, requestId: 0 }).toEqual({ ...missing.body, requestId: 0 });
    }
    expect((await custB.call(listTickets, "GET", "/api/v1/tickets")).body.items).toEqual([]);
    expect((await custA.call(listTickets, "GET", "/api/v1/tickets?scope=company")).status).toBe(403);
    expect((await custA.call(listTickets, "GET", "/api/v1/tickets?scope=all")).status).toBe(403);
    const events = await t.db.select().from(securityEvents).where(eq(securityEvents.kind, "out_of_scope_access"));
    expect(events).toHaveLength(2);
  });

  it("고객사 관리자는 자기 고객사 전체를 본다", async () => {
    const company = await adminA.call(listTickets, "GET", "/api/v1/tickets?scope=company");
    expect(company.body.items).toHaveLength(2);
    expect(company.body.items[0].requester.name).toBeTruthy();
    expect((await adminA.call(getTicket, "GET", "/t", { params: { ticketId: ids.ticketA } })).status).toBe(200);
  });

  it("담당자는 지정된 고객사와 고객사 없는 티켓만 본다", async () => {
    expect((await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all")).body.items).toEqual([]);
    const [row] = await t.db.select().from(users).where(eq(users.email, "agent@ops.test"));
    const patched = await admin.call(patchUser, "PATCH", "/u", { params: { userId: row.publicId }, body: { allCustomers: true } });
    expect(patched.status).toBe(200);
    // 범위가 바뀌면 세션이 끝난다.
    expect((await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all")).status).toBe(401);
    await signIn(agent, "agent@ops.test");
    const all = await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&limit=1");
    expect(all.body.items).toHaveLength(1);
    expect(all.body.items[0]).toMatchObject({ channel: "portal", customer: { name: "고객 A" } });
    const next = await agent.call(listTickets, "GET", `/api/v1/tickets?scope=all&limit=1&cursor=${all.body.nextCursor}`);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.items[0].id).not.toBe(all.body.items[0].id);
    expect(next.body.nextCursor).toBeNull();
    const detail = await agent.call(getTicket, "GET", "/t", { params: { ticketId: ids.ticketA } });
    expect(detail.body).toMatchObject({ channel: "portal", requesterContact: "account" });
  });
});

describe("첨부", () => {
  it("올린 파일만 첨부되고, 선언과 다른 파일·남의 업로드는 거절한다", async () => {
    const tooBig = await custA.call(createUpload, "POST", "/api/v1/uploads", { body: { fileName: "a.png", contentType: "image/png", sizeBytes: 11 * 1024 * 1024 } });
    expect(tooBig.status).toBe(413);
    const zip = await custA.call(createUpload, "POST", "/api/v1/uploads", { body: { fileName: "a.zip", contentType: "application/zip", sizeBytes: 10 } });
    expect(zip.status).toBe(422);
    const issue = async (c: ReturnType<typeof client>) =>
      (await c.call(createUpload, "POST", "/api/v1/uploads", { body: { fileName: "화면.png", contentType: "image/png", sizeBytes: PNG.length } })).body.uploadId as string;
    const put = async (uploadId: string, bytes: Uint8Array) => {
      const [row] = await t.db.select().from(uploads).where(eq(uploads.publicId, uploadId));
      t.files.set(row.storageKey, bytes);
    };
    const send = (c: ReturnType<typeof client>, uploadId: string) =>
      c.call(createTicket, "POST", "/api/v1/tickets", {
        body: { type: "incident", title: "화면이 깨집니다", body: "첨부를 봐 주세요.", attachments: [{ uploadId }] },
        headers: { "idempotency-key": key() },
      });

    const notUploaded = await issue(custA);
    expect((await send(custA, notUploaded)).body.error.code).toBe("UPLOAD_NOT_READY");
    const fake = await issue(custA);
    await put(fake, new TextEncoder().encode("MZ this is not a png"));
    expect((await send(custA, fake)).body.error.code).toBe("UPLOAD_NOT_READY");
    const good = await issue(custA);
    await put(good, PNG);
    expect((await send(custB, good)).body.error.code).toBe("UPLOAD_NOT_READY");
    const before = (await t.db.select().from(tickets)).length;
    const created = await send(custA, good);
    expect(created.status).toBe(201);
    expect((await t.db.select().from(tickets)).length).toBe(before + 1);
    expect(created.body.attachments).toEqual([{ id: expect.any(String), fileName: "화면.png", contentType: "image/png", sizeBytes: PNG.length }]);
    ids.attachment = created.body.attachments[0].id;
    // 임시 위치의 파일은 지워지고, 서명 주소로 쓸 수 없는 위치에만 남는다.
    expect([...t.files.keys()].filter((k) => k.startsWith("attachments/"))).toHaveLength(1);
    expect((await send(custA, good)).body.error.code).toBe("UPLOAD_NOT_READY");
  });

  it("내려받기는 티켓 조회 범위를 따른다", async () => {
    const mine = await custA.call(getAttachment, "GET", "/a", { params: { attachmentId: ids.attachment } });
    expect(mine.status).toBe(302);
    expect(mine.headers.get("location")).toContain("download=");
    expect((await custB.call(getAttachment, "GET", "/a", { params: { attachmentId: ids.attachment } })).status).toBe(404);
    expect((await client().call(getAttachment, "GET", "/a", { params: { attachmentId: ids.attachment } })).status).toBe(401);
  });
});

describe("공개 양식", () => {
  const visitor = client({ ip: "198.51.100.50" });
  const form = { title: "문의드립니다", body: "견적을 받고 싶습니다.", email: "Visitor@Example.com", formVersion: 1 };

  it("관리자가 양식을 만들면 로그인 없이 열 수 있다", async () => {
    const created = await admin.call(createForm, "POST", "/api/v1/admin/request-forms", {
      body: { slug: "customer-a", name: "고객 A 문의", customerId: ids.customerA, fixedType: "service_request" },
    });
    expect(created.status).toBe(201);
    ids.formA = created.body.id;
    const open = await visitor.call(getForm, "GET", "/f", { params: { slug: "customer-a" } });
    expect(open.body).toMatchObject({ name: "고객 A 문의", version: 1, fixedType: "service_request", botCheck: { siteKey: "test-site-key" } });
    expect(JSON.stringify(open.body)).not.toContain("고객 A\"");
    expect((await visitor.call(getForm, "GET", "/f", { params: { slug: "nope" } })).status).toBe(404);
  });

  it("봇 방지 검증에 실패한 제출은 티켓도 만들지 않고 양식 한도도 쓰지 않는다", async () => {
    const bot = client({ ip: "198.51.100.51" });
    const reply = await bot.call(submitForm, "POST", "/s", { params: { slug: "customer-a" }, body: { ...form, botToken: "robot" }, headers: { "idempotency-key": key() }, origin: null });
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe("BOT_CHECK_FAILED");
    const { rows } = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from rate_limit_buckets where scope = 'public_form'`);
    expect(rows[0].n).toBe(0);
  });

  it("제출하면 접수 번호만 받고, 같은 키의 재전송은 같은 번호다", async () => {
    const k = key();
    const body = { ...form, botToken: "human" };
    const first = await visitor.call(submitForm, "POST", "/s", { params: { slug: "customer-a" }, body, headers: { "idempotency-key": k }, origin: null });
    // 재전송은 봇 방지 값이 이미 쓰였어도 같은 결과를 준다.
    const second = await visitor.call(submitForm, "POST", "/s", { params: { slug: "customer-a" }, body: { ...body, botToken: "spent" }, headers: { "idempotency-key": k }, origin: null });
    expect(first.status).toBe(201);
    expect(Object.keys(first.body).sort()).toEqual(["receiptNumber", "submittedAt"]);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const [row] = await t.db.select().from(tickets).orderBy(desc(tickets.id)).limit(1);
    expect(row).toMatchObject({ channel: "public_form", type: "service_request", requesterContact: "email", replyEmail: "visitor@example.com", requesterUserId: null });
    const old = await visitor.call(submitForm, "POST", "/s", { params: { slug: "customer-a" }, body: { ...body, formVersion: 9 }, headers: { "idempotency-key": key() }, origin: null });
    expect(old.status).toBe(409);
  });

  it("공개 첨부는 받은 확인 값이 있어야 붙는다", async () => {
    const issued = await visitor.call(publicUpload, "POST", "/u", { params: { slug: "customer-a" }, body: { fileName: "a.png", contentType: "image/png", sizeBytes: PNG.length }, origin: null });
    expect(issued.status).toBe(201);
    const [row] = await t.db.select().from(uploads).where(eq(uploads.publicId, issued.body.uploadId));
    expect(row.claimHash).toBe(sha256(issued.body.claim));
    t.files.set(row.storageKey, PNG);
    const send = (claim: string) =>
      visitor.call(submitForm, "POST", "/s", {
        params: { slug: "customer-a" },
        body: { ...form, botToken: "human", attachments: [{ uploadId: issued.body.uploadId, claim }] },
        headers: { "idempotency-key": key() },
        origin: null,
      });
    expect((await send("u_guess")).body.error.code).toBe("UPLOAD_NOT_READY");
    expect((await send(issued.body.claim)).status).toBe(201);
  });

  it("한 발신지는 10분에 5번까지만 제출한다", async () => {
    const flood = client({ ip: "198.51.100.60" });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await flood.call(submitForm, "POST", "/s", { params: { slug: "customer-a" }, body: { ...form, botToken: "human" }, headers: { "idempotency-key": key() }, origin: null })).status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });
});

describe("고객사 위젯", () => {
  const site = "https://shop.customer-a.test";
  const visitor = client({ ip: "198.51.100.70" });
  const body = { type: "service_request", title: "위젯 문의", body: "배송 문의입니다.", botToken: "human" };

  it("프로젝트를 만들고 위젯을 켠다. 출처는 HTTPS 만 받는다", async () => {
    const project = await admin.call(createProject, "POST", "/api/v1/admin/projects", { body: { name: "쇼핑몰" } });
    expect(project.status).toBe(201);
    ids.project = project.body.id;
    const bad = await admin.call(putWidget, "PUT", "/w", { params: { id: ids.project }, body: { expectedVersion: 0, isActive: true, allowedOrigins: ["http://shop.customer-a.test"], formId: ids.formA } });
    expect(bad.body.error.fields).toEqual([{ field: "allowedOrigins", code: "INVALID_FORMAT" }]);
    const saved = await admin.call(putWidget, "PUT", "/w", { params: { id: ids.project }, body: { expectedVersion: 0, isActive: true, allowedOrigins: [`${site}/`], formId: ids.formA } });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ isActive: true, allowedOrigins: [site], version: 1 });
    ids.widgetKey = saved.body.publicKey;
    const stale = await admin.call(putWidget, "PUT", "/w", { params: { id: ids.project }, body: { expectedVersion: 0, isActive: false, allowedOrigins: [] } });
    expect(stale.status).toBe(409);
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "widget.configured"));
    expect(log.targetType).toBe("widget");
  });

  it("허용한 출처에만 설정과 CORS 머리글을 준다", async () => {
    const ok = await visitor.call(widgetConfig, "GET", "/w", { params: { key: ids.widgetKey }, origin: site });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(site);
    expect(ok.headers.get("access-control-allow-credentials")).toBeNull();
    const denied = await visitor.call(widgetConfig, "GET", "/w", { params: { key: ids.widgetKey }, origin: "https://evil.example" });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    const preflight = await widgetPreflight(new Request("http://localhost:3000/w", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), { params: Promise.resolve({ key: ids.widgetKey }) });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("제출하면 그 프로젝트와 고객사의 티켓이 되고, 이메일이 없으면 회신할 수 없다고 알린다", async () => {
    const reply = await visitor.call(submitWidget, "POST", "/w", { params: { key: ids.widgetKey }, body, headers: { "idempotency-key": key() }, origin: site });
    expect(reply.status).toBe(201);
    expect(reply.body.canReceiveReply).toBe(false);
    const [row] = await t.db.select().from(tickets).orderBy(desc(tickets.id)).limit(1);
    expect(row).toMatchObject({ channel: "widget", requesterContact: "none" });
    expect(row.projectId).not.toBeNull();
    const denied = await visitor.call(submitWidget, "POST", "/w", { params: { key: ids.widgetKey }, body, headers: { "idempotency-key": key() }, origin: "https://evil.example" });
    expect(denied.status).toBe(403);
  });
});

describe("API 토큰", () => {
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  let agentToken = "";
  let serviceToken = "";

  it("담당자는 비밀번호를 다시 확인하고 개인 토큰을 만든다. 원문은 한 번만 나오고 DB에는 해시만 있다", async () => {
    const wrong = await agent.call(createPersonalToken, "POST", "/t", { body: { name: "내 도구", scopes: ["tickets:read"], expiresAt, currentPassword: "wrong password 1" } });
    expect(wrong.status).toBe(401);
    const created = await agent.call(createPersonalToken, "POST", "/t", { body: { name: "내 도구", scopes: ["tickets:read"], expiresAt, currentPassword: PASSWORD } });
    expect(created.status).toBe(201);
    agentToken = created.body.token;
    expect(agentToken).toMatch(/^unk_/);
    const [row] = await t.db.select().from(apiTokens).where(eq(apiTokens.publicId, created.body.id));
    expect(row.tokenHash).toBe(sha256(agentToken));
    expect(JSON.stringify(row)).not.toContain(agentToken);
    expect((await custA.call(createPersonalToken, "POST", "/t", { body: { name: "x", scopes: ["tickets:read"], expiresAt, currentPassword: PASSWORD } })).status).toBe(403);
  });

  it("토큰은 계정의 조회 범위와 허용 범위 안에서만 동작한다", async () => {
    const api = client({ token: agentToken });
    const list = await api.call(listTickets, "GET", "/api/v1/tickets?scope=all");
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    const options = await api.call(ticketOptions, "GET", "/api/v1/ticket-options");
    expect(options.body).toMatchObject({ customers: [], token: { name: "내 도구", scopes: ["tickets:read"] } });
    // 쓰기 범위가 없다.
    const write = await api.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title: "t", body: "b" }, headers: { "idempotency-key": key() }, origin: null });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe("SCOPE_REQUIRED");
    // 토큰을 허용하지 않은 경로.
    const adminPath = await api.call(listAudit, "GET", "/api/v1/admin/audit-logs");
    expect(adminPath.status).toBe(403);
    expect(adminPath.body.error.code).toBe("TOKEN_NOT_ALLOWED");
    expect((await client({ token: "unk_not-a-real-token" }).call(listTickets, "GET", "/api/v1/tickets")).status).toBe(401);
  });

  it("고객사 서비스 계정 토큰은 그 고객사 것만 보고, 접수하면 경로가 api 로 남는다", async () => {
    const account = await admin.call(createServiceAccount, "POST", "/sa", { body: { name: "고객 A 연동", role: "customer_admin", customerId: ids.customerA } });
    expect(account.status).toBe(201);
    expect(account.body).toMatchObject({ isServiceAccount: true, email: null });
    const token = await admin.call(createServiceToken, "POST", "/sa/t", { params: { userId: account.body.id }, body: { name: "연동", scopes: ["tickets:read", "tickets:write"], expiresAt } });
    expect(token.status).toBe(201);
    serviceToken = token.body.token;
    const api = client({ token: serviceToken });
    const company = await api.call(listTickets, "GET", "/api/v1/tickets?scope=company");
    expect(company.status).toBe(200);
    const own = (await t.db.select().from(tickets).innerJoin(customers, eq(customers.id, tickets.customerId)).where(eq(customers.publicId, ids.customerA))).length;
    expect(company.body.items).toHaveLength(own);
    const created = await api.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title: "연동 접수", body: "자동 접수입니다." }, headers: { "idempotency-key": key() }, origin: null });
    expect(created.status).toBe(201);
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, created.body.id));
    expect(row.channel).toBe("api");
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.targetId, created.body.id));
    expect(log).toMatchObject({ via: "api", action: "ticket.created" });
    expect(log.apiTokenId).not.toBeNull();
  });

  it("직원 토큰으로는 고객사를 지정해 접수할 수 없다", async () => {
    const [row] = await t.db.select().from(users).where(eq(users.email, "agent@ops.test"));
    const made = await admin.call(createServiceAccount, "POST", "/sa", { body: { name: "운영 봇", role: "agent", allCustomers: true } });
    const token = await admin.call(createServiceToken, "POST", "/sa/t", { params: { userId: made.body.id }, body: { name: "봇", scopes: ["tickets:read", "tickets:write"], expiresAt } });
    const bot = client({ token: token.body.token });
    const before = (await t.db.select().from(tickets)).length;
    const leaked = await bot.call(createTicket, "POST", "/api/v1/tickets", {
      body: { type: "incident", title: "옮겨 적기", body: "다른 고객사의 내용", customerId: ids.customerA },
      headers: { "idempotency-key": key() },
      origin: null,
    });
    expect(leaked.status).toBe(403);
    expect(leaked.body.error.code).toBe("TOKEN_NOT_ALLOWED");
    expect((await t.db.select().from(tickets)).length).toBe(before);
    expect(row).toBeTruthy();
  });

  it("계정을 비활성으로 바꾸면 토큰이 폐기되고 더는 통하지 않는다", async () => {
    const [row] = await t.db.select().from(users).where(eq(users.email, "agent@ops.test"));
    const off = await admin.call(patchUser, "PATCH", "/u", { params: { userId: row.publicId }, body: { status: "inactive" } });
    expect(off.status).toBe(200);
    expect((await client({ token: agentToken }).call(listTickets, "GET", "/api/v1/tickets?scope=all")).status).toBe(401);
    const [revoked] = await t.db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(agentToken)));
    expect(revoked.revokeReason).toBe("deactivated");
    expect((await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all")).status).toBe(401);
  });

  it("변경 이력은 관리자만 보고, 비밀번호나 토큰 원문이 들어 있지 않다", async () => {
    const logs = await admin.call(listAudit, "GET", "/api/v1/admin/audit-logs?limit=100");
    expect(logs.status).toBe(200);
    const actions = new Set(logs.body.items.map((i: { action: string }) => i.action));
    for (const action of ["invitation.created", "invitation.accepted", "ticket.created", "api_token.created", "api_token.revoked", "user.status_changed"]) {
      expect(actions.has(action)).toBe(true);
    }
    const text = JSON.stringify(logs.body);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(agentToken);
    expect(text).not.toContain(serviceToken);
    expect((await custA.call(listAudit, "GET", "/api/v1/admin/audit-logs")).status).toBe(403);
    await expect(t.db.execute(sql`delete from audit_logs`)).rejects.toThrow();
  });
});
