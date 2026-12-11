import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as logout } from "@/app/api/v1/auth/logout/route";
import { POST as changePassword } from "@/app/api/v1/auth/password/route";
import { POST as resetConfirm } from "@/app/api/v1/auth/password-reset/confirm/route";
import { POST as resetRequest } from "@/app/api/v1/auth/password-reset/request/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { GET as session } from "@/app/api/v1/auth/session/route";
import { GET as listCustomers, POST as createCustomer } from "@/app/api/v1/admin/customers/route";
import { PATCH as patchOrganization } from "@/app/api/v1/admin/organization/route";
import { GET as listTickets } from "@/app/api/v1/tickets/route";
import { auditLogs, mailDeliveries, passwordResets, securityEvents, userSessions, users } from "@/server/db/schema";
import { derivedToken } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb, TEST_SECRET } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const NEW_PASSWORD = "another long phrase 7";

beforeAll(async () => {
  await resetDb(t.db);
  await t.db.execute(sql`delete from pgboss.job`).catch(() => undefined);
  const org = await createOrganization(t.db, "시험 조직");
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@ops.test", name: "관리자", password: PASSWORD, role: "admin" });
  await createHumanUser(t.db, { organizationId: org.id, email: "member@ops.test", name: "직원", password: PASSWORD, role: "member" });
});
afterAll(t.close);

describe("로그인과 세션", () => {
  it("없는 계정과 틀린 비밀번호는 같은 응답이고, 실패는 보안 이벤트에만 남는다", async () => {
    const c = client({ ip: "198.51.100.1" });
    const unknown = await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "nobody@ops.test", password: PASSWORD } });
    const wrong = await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: "wrong password 1" } });
    expect(unknown.status).toBe(401);
    expect({ ...wrong.body, requestId: 0 }).toEqual({ ...unknown.body, requestId: 0 });
    expect(await t.db.select().from(securityEvents)).toHaveLength(2);
    expect(await t.db.select().from(auditLogs)).toHaveLength(0);
  });

  it("다른 출처에서 온 요청과 모르는 필드는 거절한다", async () => {
    const c = client();
    const body = { email: "member@ops.test", password: PASSWORD };
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body, origin: "https://evil.example" })).status).toBe(400);
    const extra = await c.call(login, "POST", "/api/v1/auth/login", { body: { ...body, role: "admin" } });
    expect(extra.body.error.code).toBe("INVALID_REQUEST");
  });

  it("직원 요청자는 로그인해 세션을 읽고, 로그아웃하면 세션이 끝난다", async () => {
    const c = client();
    const signedIn = await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "Member@Ops.test", password: PASSWORD } });
    expect(signedIn.status).toBe(200);
    expect(signedIn.body).toMatchObject({ status: "signed_in", user: { role: "member", name: "직원" } });
    expect(JSON.stringify(signedIn.body)).not.toMatch(/"id":\s*\d/);
    const me = await c.call(session, "GET", "/api/v1/auth/session");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("member@ops.test");
    expect((await c.call(logout, "POST", "/api/v1/auth/logout")).status).toBe(204);
    expect((await c.call(session, "GET", "/api/v1/auth/session")).status).toBe(401);
  });

  it("같은 발신지에서 10번 틀리면 그 쌍만 잠기고, 다른 발신지의 올바른 로그인은 된다", async () => {
    const attacker = client({ ip: "198.51.100.7" });
    let last = 0;
    for (let i = 0; i < 10; i++) {
      t.advance(40_000); // 지연 구간을 건너뛴다
      last = (await attacker.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: "wrong password 1" } })).status;
    }
    expect(last).toBe(401);
    const locked = await attacker.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: PASSWORD } });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("LOGIN_LOCKED");
    // 계정 기준은 지연(최대 32초)만 건다. 지연이 지나면 다른 발신지의 본인은 들어온다.
    const owner = client({ ip: "203.0.113.77" });
    t.advance(40_000);
    expect((await owner.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: PASSWORD } })).status).toBe(200);
    const locks = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "auth.login_locked"));
    expect(locks).toHaveLength(1);
  });

  it("직원 세션은 12시간 쓰지 않으면 끝난다", async () => {
    const c = client();
    await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: PASSWORD } });
    t.advance(11 * 3600_000);
    expect((await c.call(session, "GET", "/api/v1/auth/session")).status).toBe(200);
    t.advance(12 * 3600_000 + 1000);
    expect((await c.call(session, "GET", "/api/v1/auth/session")).status).toBe(401);
  });
});

describe("관리자 로그인과 다시 인증", () => {
  const admin = client({ ip: "203.0.113.20" });

  it("관리자도 비밀번호만으로 로그인하고 바로 관리 경로를 쓴다", async () => {
    const signedIn = await admin.call(login, "POST", "/api/v1/auth/login", { body: { email: "admin@ops.test", password: PASSWORD } });
    expect(signedIn.body.status).toBe("signed_in");
    expect(signedIn.body.twoFactorSetupRequired).toBeUndefined();
    expect((await admin.call(listTickets, "GET", "/api/v1/tickets?scope=all")).status).toBe(200);
    expect((await admin.call(listCustomers, "GET", "/api/v1/admin/customers")).status).toBe(200);
    const info = await admin.call(session, "GET", "/api/v1/auth/session");
    expect(info.body.twoFactor).toBeUndefined();
  });

  it("고위험 동작은 10분이 지나면 비밀번호로 다시 인증을 요구한다", async () => {
    const first = await admin.call(patchOrganization, "PATCH", "/api/v1/admin/organization", { body: { name: "시험 조직" } });
    expect(first.body).toMatchObject({ name: "시험 조직" });
    t.advance(11 * 60_000);
    const stale = await admin.call(patchOrganization, "PATCH", "/api/v1/admin/organization", { body: { name: "시험 조직" } });
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe("REAUTH_REQUIRED");
    // 다시 인증이 필요 없는 동작은 그대로 된다.
    expect((await admin.call(createCustomer, "POST", "/api/v1/admin/customers", { body: { name: "고객 A" } })).status).toBe(201);
    const wrong = await admin.call(reauth, "POST", "/api/v1/auth/reauth", { body: { currentPassword: "wrong password 1" } });
    expect(wrong.status).toBe(401);
    // 없어진 입력(인증 코드)은 받지 않는다.
    expect((await admin.call(reauth, "POST", "/api/v1/auth/reauth", { body: { currentPassword: PASSWORD, code: "123456" } })).status).toBe(400);
    t.advance(40_000);
    const ok = await admin.call(reauth, "POST", "/api/v1/auth/reauth", { body: { currentPassword: PASSWORD } });
    expect(ok.status).toBe(204);
    expect((await admin.call(patchOrganization, "PATCH", "/api/v1/admin/organization", { body: { name: "시험 조직" } })).status).toBe(200);
  });
});

describe("비밀번호 변경과 재설정", () => {
  it("없는 주소도 같은 응답이고, 있는 계정에만 메일 작업이 큐에 들어간다", async () => {
    const c = client({ ip: "203.0.113.30" });
    const missing = await c.call(resetRequest, "POST", "/api/v1/auth/password-reset/request", { body: { email: "nobody@ops.test" } });
    const real = await c.call(resetRequest, "POST", "/api/v1/auth/password-reset/request", { body: { email: "member@ops.test" } });
    expect(missing.status).toBe(202);
    expect(real.status).toBe(202);
    const deliveries = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.kind, "password_reset"));
    expect(deliveries).toHaveLength(1);
    const { rows } = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pgboss.job where name = 'mail.send' and data->>'deliveryId' = ${deliveries[0].publicId}`,
    );
    expect(rows[0].n).toBe(1);
  });

  it("재설정 링크는 한 번만 쓸 수 있고, 쓰면 모든 세션이 끝난다", async () => {
    const before = client({ ip: "203.0.113.31" });
    await before.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: PASSWORD } });
    const [reset] = await t.db.select().from(passwordResets).orderBy(desc(passwordResets.id)).limit(1);
    const token = derivedToken(TEST_SECRET, "password_reset", reset.tokenNonce);
    const c = client({ ip: "203.0.113.32" });
    const weak = await c.call(resetConfirm, "POST", "/api/v1/auth/password-reset/confirm", { body: { token, newPassword: "password1234" } });
    expect(weak.status).toBe(422);
    expect((await c.call(resetConfirm, "POST", "/api/v1/auth/password-reset/confirm", { body: { token, newPassword: NEW_PASSWORD } })).status).toBe(204);
    expect((await c.call(resetConfirm, "POST", "/api/v1/auth/password-reset/confirm", { body: { token, newPassword: NEW_PASSWORD } })).status).toBe(422);
    expect((await before.call(session, "GET", "/api/v1/auth/session")).status).toBe(401);
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: PASSWORD } })).status).toBe(401);
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: NEW_PASSWORD } })).status).toBe(200);
  });

  it("비밀번호를 바꾸면 다른 세션이 끝나고 지금 세션은 남는다", async () => {
    const here = client({ ip: "203.0.113.33" });
    const other = client({ ip: "203.0.113.34" });
    await here.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: NEW_PASSWORD } });
    await other.call(login, "POST", "/api/v1/auth/login", { body: { email: "member@ops.test", password: NEW_PASSWORD } });
    const changed = await here.call(changePassword, "POST", "/api/v1/auth/password", { body: { currentPassword: NEW_PASSWORD, newPassword: PASSWORD } });
    expect(changed.status).toBe(204);
    expect((await here.call(session, "GET", "/api/v1/auth/session")).status).toBe(200);
    expect((await other.call(session, "GET", "/api/v1/auth/session")).status).toBe(401);
    const [member] = await t.db.select().from(users).where(eq(users.email, "member@ops.test"));
    expect(await t.db.select().from(userSessions).where(eq(userSessions.userId, member.id))).toHaveLength(1);
  });
});
