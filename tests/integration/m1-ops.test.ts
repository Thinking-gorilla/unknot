import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { apiTokens, auditLogs, mailDeliveries, organizations, serviceSubtypes, ticketCounters, users } from "@/server/db/schema";
import { bootstrapAdmin, recoverAdmin } from "@/server/ops/admin";
import { createHumanUser } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const input = { organizationName: "우리 회사", name: "첫 관리자", email: "First@Ops.test", password: PASSWORD };

beforeAll(() => resetDb(t.db));
afterAll(t.close);

describe("운영 명령", () => {
  it("bootstrap 은 조직과 첫 관리자를 만들고, 그 관리자는 바로 로그인할 수 있다", async () => {
    await expect(bootstrapAdmin(t.db, { ...input, password: "password123" })).rejects.toThrow(/흔하거나/);
    expect(await t.db.select().from(organizations)).toHaveLength(0);
    const result = await bootstrapAdmin(t.db, input);
    expect(result).toEqual({ organization: "우리 회사", email: "first@ops.test", createdOrganization: true });
    expect(await t.db.select().from(ticketCounters)).toHaveLength(1);
    expect(await t.db.select().from(serviceSubtypes)).toHaveLength(3);
    const reply = await client().call(login, "POST", "/l", { body: { email: "first@ops.test", password: PASSWORD } });
    expect(reply.body).toMatchObject({ status: "signed_in", user: { role: "admin" } });
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "admin.bootstrapped"));
    expect(log.via).toBe("system");
  });

  it("관리자가 이미 있으면 아무것도 하지 않고 실패한다", async () => {
    await expect(bootstrapAdmin(t.db, { ...input, email: "second@ops.test" })).rejects.toThrow(/이미 있습니다/);
    await expect(bootstrapAdmin(t.db, { ...input, organizationName: "다른 회사", email: "second@ops.test" })).rejects.toThrow(/조직 하나/);
    expect(await t.db.select().from(users)).toHaveLength(1);
  });

  it("recover 는 비밀번호를 다시 정하고, 세션·토큰을 끝내고, 다른 관리자에게 알린다", async () => {
    const [first] = await t.db.select().from(users);
    await createHumanUser(t.db, { organizationId: first.organizationId, email: "other@ops.test", name: "다른 관리자", password: PASSWORD, role: "admin" });
    await t.db.insert(apiTokens).values({ organizationId: first.organizationId, userId: first.id, name: "개인", tokenPrefix: "unk_abcdefgh", tokenHash: "h".repeat(64), scopes: ["tickets:read"], expiresAt: new Date(Date.now() + 3600_000), createdBy: first.id });

    await expect(recoverAdmin(t.db, t.app.queue, { email: "nobody@ops.test", reason: "기기 분실", password: "brand new phrase 42", operator: "root" })).rejects.toThrow(/활성 관리자/);
    const result = await recoverAdmin(t.db, t.app.queue, { email: "first@ops.test", reason: "기기 분실", password: "brand new phrase 42", operator: "root" });
    expect(result).toEqual({ email: "first@ops.test", notified: 1, revokedTokens: 1 });

    expect((await t.db.select().from(apiTokens))[0].revokeReason).toBe("admin_recovered");
    const c = client({ ip: "203.0.113.90" });
    expect((await c.call(login, "POST", "/l", { body: { email: "first@ops.test", password: PASSWORD } })).status).toBe(401);
    const again = await client({ ip: "203.0.113.91" }).call(login, "POST", "/l", { body: { email: "first@ops.test", password: "brand new phrase 42" } });
    expect(again.body).toMatchObject({ status: "signed_in" });
    const [notice] = await t.db.select().from(mailDeliveries);
    expect(notice).toMatchObject({ kind: "admin_notice", toEmail: "other@ops.test" });
    expect(JSON.stringify(notice.detail)).not.toContain("brand new phrase");
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "admin.recovered"));
    expect(log).toMatchObject({ via: "system", reason: "기기 분실" });
  });
});
