import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "@/server/auth/auth";
import { userAccounts, userSessions, users } from "@/server/db/schema";
import { createHumanUser, createOrganization, createServiceUser } from "@/server/services/accounts";
import { APP_URL, openTestDb, resetDb, TEST_SECRET } from "../helpers/db";

const { db, pool, close } = openTestDb();
const auth = createAuth({ pool, secret: TEST_SECRET, appUrl: APP_URL });
const PASSWORD = "correct horse battery 9";
let userId = 0;

const json = { "content-type": "application/json", origin: APP_URL };
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

beforeAll(async () => {
  await resetDb(db);
  const organization = await createOrganization(db, "시험 조직");
  const user = await createHumanUser(db, {
    organizationId: organization.id,
    email: "Admin@Ops.test",
    name: "관리자",
    password: PASSWORD,
    role: "admin",
  });
  userId = user.id;
  await createServiceUser(db, { organizationId: organization.id, name: "봇", role: "agent" });
});
afterAll(close);

describe("인증 라이브러리와 우리 테이블", () => {
  let cookie = "";

  it("자가 가입은 막혀 있다", async () => {
    const response = await auth.api.signUpEmail({
      body: { email: "x@example.com", password: PASSWORD, name: "x" },
      headers: new Headers(json),
      asResponse: true,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(users)).toHaveLength(2);
  });

  it("우리가 만든 계정으로 로그인하고 세션을 읽는다", async () => {
    const [account] = await db.select().from(userAccounts);
    expect(account.password.startsWith("$argon2id$")).toBe(true);

    const bad = await auth.api.signInEmail({
      body: { email: "admin@ops.test", password: "wrong password 1" },
      headers: new Headers(json),
      asResponse: true,
    });
    expect(bad.status).toBe(401);

    const response = await auth.api.signInEmail({
      body: { email: "admin@ops.test", password: PASSWORD },
      headers: new Headers(json),
      asResponse: true,
    });
    expect(response.status).toBe(200);
    const raw = response.headers.getSetCookie().find((c) => c.startsWith("unknot_session="))!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    cookie = cookieOf(response);

    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.email).toBe("admin@ops.test");
    expect(Number(session?.session.userId)).toBe(userId);
    const [row] = await db.select().from(userSessions);
    expect(row.userId).toBe(userId);
    expect(row.lastSeenAt).toBeInstanceOf(Date);
  });

  it("https 주소에서는 __Host- 쿠키를 쓴다", async () => {
    const secure = createAuth({ pool, secret: TEST_SECRET, appUrl: "https://unknot.example" });
    const response = await secure.api.signInEmail({
      body: { email: "admin@ops.test", password: PASSWORD },
      headers: new Headers({ "content-type": "application/json", origin: "https://unknot.example" }),
      asResponse: true,
    });
    const names = response.headers.getSetCookie().map((c) => c.split("=")[0]);
    expect(names).toContain("__Host-unknot_session");
    const raw = response.headers.getSetCookie().find((c) => c.startsWith("__Host-unknot_session="))!;
    expect(raw).toMatch(/Secure/i);
    expect(raw).not.toMatch(/Domain=/i);
  });

  it("서비스 계정은 비밀번호 계정이 없어 로그인할 수 없다", async () => {
    const [service] = await db.select().from(users).where(eq(users.isServiceAccount, true));
    const response = await auth.api.signInEmail({
      body: { email: service.email, password: PASSWORD },
      headers: new Headers(json),
      asResponse: true,
    });
    expect(response.status).toBe(401);
  });
});
