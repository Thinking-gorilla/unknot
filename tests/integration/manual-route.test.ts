import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as logout } from "@/app/api/v1/auth/logout/route";
import { GET as manual } from "@/app/manual/[[...path]]/route";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const reader = client({ ip: "198.51.100.91" });

/** 쿠키를 붙여 안내서 라우트를 부른다. 본문이 HTML·그림이라 client.call 대신 직접 부른다. */
async function open(pathname: string, cookie?: string) {
  const parts = pathname.replace(/^\/manual\/?/, "").split("/").filter(Boolean);
  const headers = new Headers(cookie ? { cookie } : {});
  return manual(new Request(`${APP_URL}${pathname}`, { headers }), { params: Promise.resolve(parts.length ? { path: parts } : {}) });
}
const cookieOf = (account = reader) => [...account.jar].map(([k, v]) => `${k}=${v}`).join("; ");

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "안내서 조직");
  await createHumanUser(t.db, { organizationId: org.id, email: "reader@manual.test", name: "읽는 사람", password: PASSWORD, role: "member" });
  await createHumanUser(t.db, { organizationId: org.id, email: "agent@manual.test", name: "담당자", password: PASSWORD, role: "agent" });
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@manual.test", name: "관리자", password: PASSWORD, role: "admin" });
});
afterAll(() => t.close());

describe("사용 안내서는 로그인한 사람만 본다", () => {
  it("로그인하지 않으면 로그인 화면으로 보내고, 돌아올 주소를 붙인다", async () => {
    const res = await open("/manual/lessons/01-login.html");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?next=%2Fmanual%2Flessons%2F01-login.html");
    expect((await open("/manual/images/login.jpg")).status).toBe(302);
    const workflow = await open("/manual/workflow.html");
    expect(workflow.headers.get("location")).toBe("/login?next=%2Fmanual%2Fworkflow.html");
  });

  it("로그인하면 화면, 그림, 스타일을 받는다", async () => {
    const res = await reader.call(login, "POST", "/api/v1/auth/login", { body: { email: "reader@manual.test", password: PASSWORD } });
    expect(res.status).toBe(200);
    const page = await open("/manual/index.html", cookieOf());
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    const indexHtml = await page.text();
    expect(indexHtml).toContain("unknot 사용 안내서");
    expect(indexHtml).toContain('href="workflow.html"');
    const workflow = await open("/manual/workflow.html", cookieOf());
    expect(workflow.status).toBe(200);
    expect(await workflow.text()).toContain("<h1>요청 처리 흐름</h1>");
    const image = await open("/manual/images/login.jpg", cookieOf());
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/jpeg");
    expect((await open("/manual/assets/manual.css", cookieOf())).headers.get("content-type")).toContain("text/css");
    const root = await open("/manual", cookieOf());
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/manual/index.html");
  });

  it("생성기, 설명서, 상위 폴더, 없는 파일은 열리지 않는다", async () => {
    for (const p of ["/manual/_src/build.mjs", "/manual/README.md", "/manual/../PRD.md", "/manual/lessons/..%2F..%2FPRD.md", "/manual/nothing.html", "/manual/.hidden.html"]) {
      const parts = p.replace(/^\/manual\//, "").split("/").map(decodeURIComponent);
      const res = await manual(new Request(`${APP_URL}/manual/x`, { headers: { cookie: cookieOf() } }), { params: Promise.resolve({ path: parts }) });
      expect(res.status, p).toBe(404);
    }
  });

  it("로그인 역할에 맞는 목차와 탐색 링크를 내보낸다", async () => {
    const requesterHtml = await (await open("/manual/index.html", cookieOf())).text();
    expect(requesterHtml).toContain('href="lessons/03-follow.html"');
    expect(requesterHtml).not.toContain('href="lessons/07-projects.html"');
    expect(requesterHtml).not.toContain('href="lessons/09-admin-people.html"');
    expect(requesterHtml).not.toContain('href="launch.html"');

    for (const role of ["agent", "admin"] as const) {
      const account = client({ ip: "198.51.100.92" });
      const res = await account.call(login, "POST", "/api/v1/auth/login", { body: { email: `${role}@manual.test`, password: PASSWORD } });
      expect(res.status).toBe(200);
      const html = await (await open("/manual/index.html", cookieOf(account))).text();
      expect(html).toContain('href="lessons/03-follow.html"');
      expect(html).toContain('href="lessons/07-projects.html"');
      expect(html.includes('href="lessons/09-admin-people.html"')).toBe(role === "admin");
      expect(html.includes('href="launch.html"')).toBe(role === "admin");
    }
  });

  it("로그아웃하면 다시 막힌다", async () => {
    await reader.call(logout, "POST", "/api/v1/auth/logout");
    expect((await open("/manual/index.html", cookieOf())).status).toBe(302);
  });
});
