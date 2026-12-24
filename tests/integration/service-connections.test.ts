import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { POST as checkRoute } from "@/app/api/v1/admin/services/[service]/check/route";
import { POST as disconnectRoute } from "@/app/api/v1/admin/services/[service]/disconnect/route";
import { PUT as putAnthropic } from "@/app/api/v1/admin/services/anthropic/route";
import { PUT as putGithub } from "@/app/api/v1/admin/services/github/route";
import { PUT as putKeys } from "@/app/api/v1/admin/services/jira/projects/[projectId]/route";
import { GET as jiraProjects } from "@/app/api/v1/admin/services/jira/projects/route";
import { PUT as putJira } from "@/app/api/v1/admin/services/jira/route";
import { GET as listServices } from "@/app/api/v1/admin/services/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { githubRegistrationUrl } from "@/lib/services";
import { auditLogs, githubInstallations, projects, serviceConnections } from "@/server/db/schema";
import { refreshConnections } from "@/server/integrations/connections";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { jiraKeysOf, jiraOf } from "@/server/services/service-connections";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

/** 외부 서비스 연결(API 명세 26장). 외부 요청은 모두 가짜로 받는다. */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.210" });
const agent = client({ ip: "198.51.100.211" });
const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const jira = { site: "https://demo.atlassian.net", email: "bot@example.test", token: "jira-secret-token" };
const app42 = { appId: "42", clientId: "Iv1.demo", clientSecret: "client-secret-value", privateKey: pem };
let orgId = 0;
let userId = 0;
let project = { id: 0, publicId: "" };

const remote = vi.fn(async (input: string | URL | Request): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/myself")) return Response.json({ displayName: "연동 계정" });
  if (url.includes("/project/search")) {
    const start = Number(new URL(url).searchParams.get("startAt"));
    return Response.json({ values: [{ key: start ? "CLP" : "CL", name: "프로젝트" }], isLast: start > 0 });
  }
  if (url.endsWith("/app")) return Response.json({ slug: "unknot-demo", client_id: "Iv1.demo", permissions: { issues: "write", metadata: "read" }, events: [] });
  if (url.includes("/v1/models/")) return Response.json({ id: "claude-haiku-5-5", type: "model", display_name: "Haiku", created_at: "2026-01-01T00:00:00Z" });
  throw Error("예상하지 않은 요청 " + url);
});
const refuse = (status: number) => remote.mockImplementationOnce(async () => Response.json({ type: "error", error: { type: "x", message: "x" } }, { status, headers: { "x-should-retry": "false" } }));
const params = (service: string) => ({ params: { service } });
const rowOf = async (service: "github" | "jira" | "anthropic") => (await t.db.select().from(serviceConnections).where(eq(serviceConnections.service, service)))[0];

beforeAll(async () => {
  await resetDb(t.db);
  vi.stubGlobal("fetch", remote);
  orgId = (await createOrganization(t.db, "연결 시험")).id;
  const base = { organizationId: orgId, password: PASSWORD };
  userId = (await createHumanUser(t.db, { ...base, email: "svc-admin@example.test", name: "관리자", role: "admin" })).id;
  await createHumanUser(t.db, { ...base, email: "svc-agent@example.test", name: "담당자", role: "agent" });
  [project] = await t.db.insert(projects).values({ organizationId: orgId, name: "CLMS" }).returning();
  expect((await admin.call(login, "POST", "/auth/login", { body: { email: "svc-admin@example.test", password: PASSWORD } })).status).toBe(200);
  expect((await agent.call(login, "POST", "/auth/login", { body: { email: "svc-agent@example.test", password: PASSWORD } })).status).toBe(200);
});
afterEach(() => remote.mockClear());
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

it("관리자만 볼 수 있고 아무것도 없으면 모두 연결 안 됨이다", async () => {
  expect((await agent.call(listServices, "GET", "/admin/services")).status).toBe(403);
  const view = (await admin.call(listServices, "GET", "/admin/services")).body;
  expect(view.services.map((s: { service: string; source: unknown; version: number }) => [s.service, s.source, s.version])).toEqual([["github", null, 0], ["jira", null, 0], ["anthropic", null, 0]]);
  expect((await admin.call(checkRoute, "POST", "/admin/services/jira/check", params("jira"))).body.error.code).toBe("SERVICE_NOT_CONNECTED");
  expect((await admin.call(checkRoute, "POST", "/admin/services/other/check", params("other"))).status).toBe(404);
});

it("Jira는 확인된 값만 암호화해 저장하고, 바로 적용하고, 해제하면 되돌린다", async () => {
  const put = (body: object) => admin.call(putJira, "PUT", "/admin/services/jira", { body });
  for (const site of ["https://demo.atlassian.net.evil.test", "http://demo.atlassian.net", "https://127.0.0.1", "https://a@demo.atlassian.net"]) {
    expect((await put({ expectedVersion: 0, ...jira, site })).status).toBe(422);
  }
  expect(remote).not.toHaveBeenCalled();
  refuse(401);
  expect((await put({ expectedVersion: 0, ...jira })).body.error.code).toBe("SERVICE_REJECTED");
  refuse(503);
  expect((await put({ expectedVersion: 0, ...jira })).body.error.code).toBe("SERVICE_UNREACHABLE");
  expect(await rowOf("jira")).toBeUndefined();

  const saved = await put({ expectedVersion: 0, ...jira });
  expect(saved.body).toMatchObject({ source: "settings", version: 1, checkError: null, config: { site: jira.site, account: "연동 계정" } });
  expect(JSON.stringify(saved.body)).not.toContain(jira.token);
  expect(JSON.stringify(await rowOf("jira"))).not.toContain(jira.token);
  expect(JSON.stringify(await t.db.select().from(auditLogs))).not.toContain(jira.token);
  expect(t.app.jira).toEqual({ JIRA_URL: jira.site, JIRA_EMAIL: jira.email, JIRA_TOKEN: jira.token });
  expect(jiraOf(t.app).keyOf("https://demo.atlassian.net/browse/CL-1")).toBe("CL-1");
  expect((await admin.call(jiraProjects, "GET", "/admin/services/jira/projects")).body.items.map((p: { key: string }) => p.key)).toEqual(["CL", "CLP"]);

  // 같은 계정이면 토큰을 비워도 되지만, 계정이 바뀌면 다시 넣어야 한다(저장된 토큰을 다른 곳으로 보내지 않는다).
  expect((await put({ expectedVersion: 1, site: jira.site, email: jira.email })).body.version).toBe(2);
  remote.mockClear();
  expect((await put({ expectedVersion: 2, site: "https://other.atlassian.net", email: jira.email })).body.error.fields).toEqual([{ field: "token", code: "REQUIRED" }]);
  expect(remote).not.toHaveBeenCalled();
  expect((await put({ expectedVersion: 1, ...jira })).body.error.code).toBe("VERSION_CONFLICT");

  refuse(401);
  expect((await admin.call(checkRoute, "POST", "/admin/services/jira/check", params("jira"))).body).toMatchObject({ source: "settings", checkError: "rejected" });
  const off = await admin.call(disconnectRoute, "POST", "/admin/services/jira/disconnect", { ...params("jira"), body: { expectedVersion: 2 } });
  expect(off.body).toMatchObject({ source: null, version: 3, config: {} });
  expect((await rowOf("jira")).secretSealed).toBeNull();
  expect(t.app.jira).toBeUndefined();
  expect((await put({ expectedVersion: 3, ...jira })).body.version).toBe(4);
});

it("프로젝트 키는 저장 값이 먼저고, 없으면 환경 값을 쓴다", async () => {
  const env = t.app.env;
  const put = (body: object) => admin.call(putKeys, "PUT", `/admin/services/jira/projects/${project.publicId}`, { params: { projectId: project.publicId }, body });
  t.app.env = { ...env, MCP_JIRA_PROJECTS: JSON.stringify({ [project.publicId]: ["ENV"] }) };
  try {
    expect(jiraKeysOf(t.app, { publicId: project.publicId, jiraKeys: [] })).toEqual({ keys: ["ENV"], source: "env" });
    expect((await put({ expectedKeys: [], keys: ["CL"] })).body.error.code).toBe("VERSION_CONFLICT");
    expect((await put({ expectedKeys: ["ENV"], keys: ["CL", "CL"] })).body).toMatchObject({ keys: ["CL"], source: "settings" });
    expect((await put({ expectedKeys: ["CL"], keys: ["cl) OR (x"] })).status).toBe(422);
    expect((await put({ expectedKeys: ["CL"], keys: [] })).body).toMatchObject({ keys: ["ENV"], source: "env" });
  } finally {
    t.app.env = env;
  }
});

it("Claude API는 모델까지 확인하고, 다른 프로세스에서 바꾼 값도 읽는다", async () => {
  const put = (body: object) => admin.call(putAnthropic, "PUT", "/admin/services/anthropic", { body });
  const before = t.app.ai;
  refuse(404);
  expect((await put({ expectedVersion: 0, apiKey: "sk-test", model: "none" })).body.error.code).toBe("SERVICE_MODEL_UNKNOWN");
  refuse(401);
  expect((await put({ expectedVersion: 0, apiKey: "sk-test", model: "claude-haiku-5-5" })).body.error.code).toBe("SERVICE_REJECTED");
  expect((await put({ expectedVersion: 0, apiKey: "sk-test", model: "claude-haiku-5-5" })).body.source).toBe("settings");
  expect(t.app.ai?.model).toBe("claude-haiku-5-5");

  const row = await rowOf("anthropic");
  await t.db.update(serviceConnections).set({ config: { model: "claude-opus-5-6" }, version: 2 }).where(eq(serviceConnections.id, row.id));
  await refreshConnections(t.app, true);
  expect(t.app.ai?.model).toBe("claude-opus-5-6");
  // 열 수 없는 값이면 환경 값으로 넘어가지 않고 끈다.
  await t.db.update(serviceConnections).set({ secretSealed: "broken", version: 3 }).where(eq(serviceConnections.id, row.id));
  await refreshConnections(t.app, true);
  expect(t.app.ai).toBeNull();
  const view = (await admin.call(listServices, "GET", "/admin/services")).body;
  expect(view.services[2]).toMatchObject({ source: "settings", checkError: "unreadable" });
  expect((await admin.call(disconnectRoute, "POST", "/admin/services/anthropic/disconnect", { ...params("anthropic"), body: { expectedVersion: 3 } })).status).toBe(200);
  expect(t.app.ai).toBe(before);
});

it("GitHub App은 이름과 빠진 권한을 읽고, 설치가 연결된 동안에는 바꾸지 못한다", async () => {
  const put = (body: object) => admin.call(putGithub, "PUT", "/admin/services/github", { body });
  const before = t.app.github;
  expect((await put({ expectedVersion: 0, ...app42, privateKey: "not a key" })).body.error.fields).toEqual([{ field: "privateKey", code: "INVALID_FORMAT" }]);
  expect((await put({ expectedVersion: 0, ...app42, clientId: "Iv1.other" })).body.error.code).toBe("SERVICE_REJECTED");
  const saved = (await put({ expectedVersion: 0, ...app42 })).body;
  expect(saved.config).toMatchObject({ slug: "unknot-demo", webhook: false });
  expect(saved.config.missing).toContain("contents:read");
  expect(saved.config.missing).not.toContain("event:issues");
  expect(t.app.github!.installUrl("s")).toContain("unknot-demo");
  // 웹훅 비밀값을 넣지 않았으면 어떤 서명도 받지 않는다.
  expect(t.app.github!.verifySignature(Buffer.from("{}"), "sha256=" + "0".repeat(64))).toBe(false);

  await t.db.insert(githubInstallations).values({ organizationId: orgId, installationId: 7, accountLogin: "demo", accountType: "Organization", status: "active", connectedBy: userId } as typeof githubInstallations.$inferInsert);
  expect((await put({ expectedVersion: 1, ...app42, appId: "43" })).body.error.code).toBe("SERVICE_IN_USE");
  expect((await admin.call(disconnectRoute, "POST", "/admin/services/github/disconnect", { ...params("github"), body: { expectedVersion: 1 } })).body.error.code).toBe("SERVICE_IN_USE");
  expect((await put({ expectedVersion: 1, appId: "42", clientId: "Iv1.demo", webhookSecret: "0123456789abcdef" })).body.config).toMatchObject({ webhook: true });
  await t.db.update(githubInstallations).set({ status: "removed" });
  expect((await admin.call(disconnectRoute, "POST", "/admin/services/github/disconnect", { ...params("github"), body: { expectedVersion: 2 } })).status).toBe(200);
  expect(t.app.github).toBe(before);
});

it("App 등록 주소에는 권한과 콜백을 채우고, 웹훅을 받을 수 없으면 뺀다", () => {
  const info = { callbackUrl: "https://a.test/cb", webhookUrl: "https://a.test/hook", webhookReachable: true };
  const url = new URL(githubRegistrationUrl(info, "acme"));
  expect(url.pathname).toBe("/organizations/acme/settings/apps/new");
  expect([url.searchParams.get("issues"), url.searchParams.get("callback_urls[]"), url.searchParams.get("organization_projects")]).toEqual(["write", info.callbackUrl, "write"]);
  expect(url.searchParams.getAll("events[]")).toContain("deployment_review");
  const local = new URL(githubRegistrationUrl({ ...info, webhookReachable: false }, ""));
  expect([local.pathname, local.searchParams.get("webhook_active"), local.searchParams.get("webhook_url")]).toEqual(["/settings/apps/new", "false", null]);
});
