import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST as invite } from "@/app/api/v1/admin/invitations/route";
import { POST as revoke } from "@/app/api/v1/admin/invitations/[id]/revoke/route";
import { POST as register } from "@/app/api/v1/admin/users/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { REAUTH_WINDOW_MS } from "@/server/auth/actor";
import { auditLogs, customers, mailDeliveries } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const admin = client({ ip: "203.0.113.21" });
const agent = client({ ip: "203.0.113.22" });
const currentPassword = "fresh cucumber combo 4!";
const initialPassword = "correct horse battery 9!";
const registration = { name: "신규 사용자", email: "direct@customer.test", password: initialPassword, role: "customer" };
const create = (c: ReturnType<typeof client>, body: object) => c.call(register, "POST", "/api/v1/admin/users", { body });
const signIn = (c: ReturnType<typeof client>, email: string, password: string) =>
  c.call(login, "POST", "/api/v1/auth/login", { body: { email, password } });
let customerId: string;
let inactiveId: string;
let otherOrgCustomerId: string;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  const other = await createOrganization(t.db, "다른 조직");
  const [active, inactive, external] = await t.db.insert(customers).values([
    { organizationId: org.id, name: "활성 고객사" },
    { organizationId: org.id, name: "비활성 고객사", isActive: false },
    { organizationId: other.id, name: "다른 조직 고객사" },
  ]).returning();
  customerId = active.publicId;
  inactiveId = inactive.publicId;
  otherOrgCustomerId = external.publicId;
  await createHumanUser(t.db, { organizationId: org.id, email: "ops@unknot.test", name: "관리자", password: currentPassword, role: "admin" });
  await createHumanUser(t.db, { organizationId: org.id, email: "agent@unknot.test", name: "담당자", password: currentPassword, role: "agent" });
  expect((await signIn(admin, "ops@unknot.test", currentPassword)).status).toBe(200);
  expect((await signIn(agent, "agent@unknot.test", currentPassword)).status).toBe(200);
});
afterAll(t.close);

it("재인증한 관리자만 고객 계정을 등록하고, 새 계정은 메일 없이 바로 로그인한다", async () => {
  const body = { ...registration, email: " DIRECT@customer.test ", customerId };
  expect((await create(agent, body)).body.error.code).toBe("ACTION_NOT_ALLOWED");
  t.advance(REAUTH_WINDOW_MS + 1000);
  expect((await create(admin, body)).body.error.code).toBe("REAUTH_REQUIRED");
  expect((await admin.call(reauth, "POST", "/api/v1/auth/reauth", { body: { currentPassword } })).status).toBe(204);

  const registered = await create(admin, body);
  expect(registered.status).toBe(201);
  expect(registered.body).toMatchObject({ email: registration.email, status: "active", role: "customer", customer: { id: customerId } });
  expect(registered.body).not.toHaveProperty("password");
  const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "user.registered"));
  expect(log.after).toEqual({ role: "customer", customerId });
  expect(await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.toEmail, registration.email))).toEqual([]);

  const signedIn = await signIn(client({ ip: "203.0.113.23" }), registration.email, initialPassword);
  expect(signedIn.status).toBe(200);
  expect(signedIn.body).toMatchObject({ user: { role: "customer", customer: { id: customerId } }, home: "/portal/tickets" });
  expect((await create(admin, body)).body.error.fields).toEqual([{ field: "email", code: "DUPLICATE" }]);
});

it("고객사 소속과 비밀번호 정책을 적용한다", async () => {
  const body = { ...registration, email: "next@customer.test" };
  expect((await create(admin, body)).body.error.fields).toEqual([{ field: "customerId", code: "REQUIRED" }]);
  expect((await create(admin, { ...body, customerId: inactiveId })).body.error.fields).toEqual([{ field: "customerId", code: "NOT_ALLOWED" }]);
  expect((await create(admin, { ...body, customerId: otherOrgCustomerId })).status).toBe(404);
  expect((await create(admin, { ...body, customerId, role: "agent" })).body.error.fields).toEqual([{ field: "customerId", code: "NOT_ALLOWED" }]);
  expect((await create(admin, { ...body, customerId, password: "1234567890" })).body.error.fields).toEqual([{ field: "password", code: "WEAK_PASSWORD" }]);
});

it("같은 이메일을 동시에 초대·등록해도 하나만 성공하고, 취소한 초대는 등록을 막지 않는다", async () => {
  const body = { ...registration, email: "both@unknot.test", role: "member" };
  const sendInvite = () => admin.call(invite, "POST", "/api/v1/admin/invitations", { body: { email: body.email, role: body.role } });
  const [invited, direct] = await Promise.all([sendInvite(), create(admin, body)]);
  expect([invited.status, direct.status].sort()).toEqual([201, 422]);
  if (invited.status === 201) {
    expect(direct.body.error.fields).toEqual([{ field: "email", code: "DUPLICATE" }]);
    const id = invited.body.id;
    expect((await admin.call(revoke, "POST", `/api/v1/admin/invitations/${id}/revoke`, { params: { id } })).status).toBe(204);
    expect((await create(admin, body)).status).toBe(201);
  } else {
    expect(invited.body.error.fields).toEqual([{ field: "email", code: "DUPLICATE" }]);
  }
});
