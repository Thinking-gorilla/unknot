import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PATCH as patchUser } from "@/app/api/v1/admin/users/[userId]/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { PUT as putGithub } from "@/app/api/v1/me/accounts/github/route";
import { DELETE as dropJira, PUT as putJira } from "@/app/api/v1/me/accounts/jira/route";
import { GET as accounts } from "@/app/api/v1/me/accounts/route";
import { POST as bring } from "@/app/api/v1/me/work/import/route";
import { GET as issuesRoute } from "@/app/api/v1/me/work/issues/route";
import { PUT as putView } from "@/app/api/v1/me/view-mode/route";
import { GET as session } from "@/app/api/v1/auth/session/route";
import { GET as projectList } from "@/app/api/v1/projects/route";
import { GET as connections } from "@/app/api/v1/projects/[projectId]/connections/route";
import { GET as work } from "@/app/api/v1/me/work/route";
import { POST as postRoute } from "@/app/api/v1/tasks/[taskId]/post/route";
import { GET as taskRoute, PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { githubInstallations, githubRepositories, jiraAccounts, projectMembers, projects } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub, linkRepo } from "../helpers/github";

/** 내 업무와 개인 계정(API 명세 28장). Jira와 GitHub는 가짜로 받는다. */
const t = createTestApp();
const github = fakeGitHub();
const PASSWORD = "correct horse battery 9";
const site = "https://demo.atlassian.net";
const me = client({ ip: "198.51.100.230" });
const mate = client({ ip: "198.51.100.231" });
const admin = client({ ip: "198.51.100.232" });
const customer = client({ ip: "198.51.100.233" });
type Person = { id: number; publicId: string };
const people: Record<string, Person> = {};
let clms: Person, clp: Person, other: Person;

// 이슈 번호 → 담당 계정과 상태 분류
const store = new Map<string, [string | null, string]>([["CL-1", ["acc-me", "new"]], ["CL-2", ["acc-me", "indeterminate"]], ["CL-3", ["acc-mate", "new"]], ["CL-4", ["acc-me", "new"]]]);
const who = (init?: RequestInit) => Buffer.from(String((init?.headers as Record<string, string>).authorization).slice(6), "base64").toString().split(":token-")[1];
const raw = (key: string) => {
  const [accountId, category] = store.get(key)!;
  return { key, fields: { summary: key + " 제목", assignee: accountId ? { accountId, displayName: accountId } : null, status: { name: category, statusCategory: { key: category } } } };
};
const remote = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
  const url = new URL(input);
  const name = who(init);
  if (url.origin !== site || !["me", "mate"].includes(name)) return new Response(null, { status: 401 });
  if (url.pathname.endsWith("/myself")) return Response.json({ accountId: "acc-" + name, displayName: "지라 " + name });
  if (url.pathname.endsWith("/bulkfetch")) return Response.json({ issues: (JSON.parse(String(init?.body)) as { issueIdsOrKeys: string[] }).issueIdsOrKeys.filter((key) => store.has(key)).map(raw) });
  if (url.pathname.endsWith("/search/jql")) {
    expect(url.searchParams.get("jql")).toBe('project in ("CL") AND assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC');
    return Response.json({ issues: [...store].filter(([, [account, category]]) => account === "acc-" + name && category !== "done").map(([key]) => raw(key)) });
  }
  if (init?.method === "POST") return Response.json({ id: "9001" });
  return Response.json(raw(url.pathname.split("/").pop()!));
});
const get = async (c: typeof me, route: typeof accounts) => (await c.call(route, "GET", "/x")).body;
const take = (c: typeof me, items: [string, Person][]) => c.call(bring, "POST", "/x", { body: { items: items.map(([url, project]) => ({ url, projectId: project.publicId })) } });
const browse = (key: string) => `${site}/browse/${key}`;

beforeAll(async () => {
  await resetDb(t.db);
  vi.stubGlobal("fetch", remote);
  t.app.env = { ...t.app.env, JIRA_URL: site, JIRA_EMAIL: "bot@example.test", JIRA_TOKEN: "token-shared" };
  t.app.github = github.client;
  const org = await createOrganization(t.db, "내 업무 시험");
  for (const [name, c, role] of [["me", me, "agent"], ["mate", mate, "agent"], ["admin", admin, "admin"], ["customer", customer, "member"]] as const) {
    people[name] = await createHumanUser(t.db, { organizationId: org.id, password: PASSWORD, role, email: `work-${name}@example.test`, name });
    expect((await c.call(login, "POST", "/x", { body: { email: `work-${name}@example.test`, password: PASSWORD } })).status).toBe(200);
  }
  [clms, clp, other] = await t.db.insert(projects).values([{ organizationId: org.id, name: "CLMS", jiraKeys: ["CL"] }, { organizationId: org.id, name: "CLP", jiraKeys: ["CL"] }, { organizationId: org.id, name: "남의 것", jiraKeys: ["ZZ"] }]).returning();
  await t.db.insert(projectMembers).values([[clms, "me"], [clms, "mate"], [clp, "me"], [other, "mate"]].map(([project, name]) =>
    ({ projectId: (project as Person).id, userId: people[name as string].id, role: "member" as const, addedBy: people.admin.id })));
  github.installations.set(42, { accountLogin: "demo", repos: [{ fullName: "demo/web", repoId: 11, isPrivate: true }], users: [] });
  const [installation] = await t.db.insert(githubInstallations).values({ organizationId: org.id, installationId: 42, accountLogin: "demo", accountType: "Organization", connectedBy: people.admin.id }).returning();
  const [repo] = await t.db.insert(githubRepositories).values({ organizationId: org.id, installationRef: installation.id, repoId: 11, fullName: "demo/web", isPrivate: true, allowed: true }).returning();
  await linkRepo(t.db, clms.publicId, repo.id, "web");
});
beforeEach(() => void remote.mockClear());
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

it("계정이 없으면 이유를 알리고 공용 토큰을 쓰지 않는다", async () => {
  expect((await customer.call(accounts, "GET", "/x")).status).toBe(403);
  expect(await get(me, accounts)).toEqual({ jiraSite: site, jira: null, github: null });
  expect(await get(me, issuesRoute)).toMatchObject({ items: [], jira: "required", github: "required" });
  expect(await get(admin, issuesRoute)).toMatchObject({ items: [], jira: "unset", github: "unset" });
  expect(remote).not.toHaveBeenCalled();
});

it("확인된 본인 토큰만 암호화해 저장하고, 한 계정은 한 사람만 쓴다", async () => {
  const connect = (c: typeof me, token: string) => c.call(putJira, "PUT", "/x", { body: { email: "a@example.test", token } });
  for (const c of [me, mate]) expect((await c.call(reauth, "POST", "/x", { body: { currentPassword: PASSWORD } })).status).toBeLessThan(300);
  expect((await connect(me, "token-wrong")).body.error.code).toBe("SERVICE_REJECTED");
  expect(await t.db.select().from(jiraAccounts)).toHaveLength(0);
  const saved = await connect(me, "token-me");
  expect(saved.body.jira).toMatchObject({ name: "지라 me", usable: true });
  expect(JSON.stringify(saved.body)).not.toContain("token-me");
  expect((await t.db.select().from(jiraAccounts))[0].tokenSealed).not.toContain("token-me");
  expect((await connect(mate, "token-me")).body.error.fields[0]).toEqual({ field: "email", code: "DUPLICATE" });
  expect((await connect(mate, "token-mate")).status).toBe(200);
  expect((await me.call(putGithub, "PUT", "/x", { body: { login: "Octo-Me" } })).body.github).toBe("octo-me");
  expect((await mate.call(putGithub, "PUT", "/x", { body: { login: "octo-me" } })).body.error.fields[0].code).toBe("DUPLICATE");
});

it("나에게 배정된 이슈만 모아 가져오면 내 작업이 된다", async () => {
  const mine = github.addIssue("demo/web", "내 이슈");
  mine.assignees = ["someone", "octo-me"];
  const theirs = github.addIssue("demo/web", "남의 이슈");
  theirs.assignees = ["someone"];
  const hub = `https://github.com/demo/web/issues/${mine.number}`;
  const before = await get(me, issuesRoute);
  expect(before.items.map((item: { key: string }) => item.key)).toEqual(["CL-1", "CL-2", "CL-4", `demo/web#${mine.number}`]);
  expect(before.items[0].projects.map((p: { name: string }) => p.name)).toEqual(["CLMS", "CLP"]);
  expect(before.items[3].projects.map((p: { name: string }) => p.name)).toEqual(["CLMS"]);

  const done = (await take(me, [[browse("CL-1"), clms], [browse("CL-2"), clp], [browse("CL-3"), clms], [browse("CL-4"), other], [hub, clms], [`https://github.com/demo/web/issues/${theirs.number}`, clms]])).body;
  expect(done.created.map((item: { url: string }) => item.url)).toEqual([browse("CL-1"), browse("CL-2"), hub]);
  expect(done.failed.sort()).toEqual([browse("CL-3"), browse("CL-4"), `https://github.com/demo/web/issues/${theirs.number}`].sort());
  const list = (await get(me, work)).items;
  expect(list.map((task: { title: string; status: string; project: { name: string }; assignee: { id: string } }) => [task.title, task.status, task.project.name, task.assignee.id === people.me.publicId]))
    .toEqual([["CL-2 제목", "in_progress", "CLP", true], ["CL-1 제목", "todo", "CLMS", true], ["내 이슈", "todo", "CLMS", true]]);
  expect((await get(me, issuesRoute)).items.map((item: { key: string }) => item.key)).toEqual(["CL-4"]);
  expect((await take(me, [[browse("CL-1"), clms], [hub, clms]])).body).toMatchObject({ created: [], skipped: [browse("CL-1"), hub] });

  // 다른 사람의 작업에 이미 연결된 이슈는 그 작업을 알려 준다.
  expect((await take(mate, [[browse("CL-3"), clms]])).body.created).toHaveLength(1);
  store.set("CL-3", ["acc-me", "new"]);
  expect((await get(me, issuesRoute)).items.find((item: { key: string }) => item.key === "CL-3").task).toMatchObject({ projectId: clms.publicId, assignee: "mate" });
});

it("공수는 미리 본 뒤 본인 토큰으로 한 번만 남긴다", async () => {
  const [task] = (await get(me, work)).items.filter((item: { title: string }) => item.title === "CL-1 제목");
  const params = { taskId: task.id };
  const logged = (await me.call(patchTask, "PATCH", "/x", { params, body: { expectedVersion: task.version, work: { kind: "log", minutes: 30, note: "원인 확인" } } })).body;
  const body = { expectedVersion: logged.version, url: browse("CL-1"), entry: logged.work.events.at(-1).id };
  const send = (c: typeof me, extra = {}) => c.call(postRoute, "POST", "/x", { params, body: { ...body, ...extra } });
  const { confirmation, untrustedContent } = (await send(me)).body;
  expect(untrustedContent.preview).toMatchObject({ minutes: 30, note: "원인 확인" });
  // 다른 사람의 공수는 내 이름으로 보낼 수 없다.
  expect((await send(mate, { confirmation })).body.error.code).toBe("ACTION_NOT_ALLOWED");
  remote.mockClear();
  expect((await send(me, { confirmation })).body.remoteId).toBe("9001");
  const posts = remote.mock.calls.filter(([url]) => url.includes("/worklog"));
  expect(posts.map(([, init]) => who(init))).toEqual(["me"]);
  const after = (await me.call(taskRoute, "GET", "/x", { params })).body;
  expect(after.work.events.at(-1).action).toMatchObject({ kind: "posted", remoteId: "9001" });
  const again = (await send(me, { expectedVersion: after.version })).body.confirmation;
  remote.mockClear();
  expect((await send(me, { expectedVersion: after.version, confirmation: again })).status).toBe(422);
  expect(remote.mock.calls.some(([url]) => url.includes("/worklog"))).toBe(false);
});

it("만료된 토큰을 알리고, 연결 해제와 비활성화 때 토큰을 지운다", async () => {
  remote.mockImplementationOnce(async () => new Response(null, { status: 401 }));
  expect(await get(me, issuesRoute)).toMatchObject({ jira: "rejected", github: "ok" });
  // 조직의 사이트가 바뀌면 옛 토큰을 새 주소로 보내지 않는다.
  const env = t.app.env;
  t.app.env = { ...env, JIRA_URL: "https://moved.atlassian.net" };
  remote.mockClear();
  expect((await get(me, accounts)).jira.usable).toBe(false);
  expect((await get(me, issuesRoute)).jira).toBe("required");
  expect(remote).not.toHaveBeenCalled();
  t.app.env = env;
  expect((await me.call(dropJira, "DELETE", "/x")).body.jira).toBeNull();
  await admin.call(reauth, "POST", "/x", { body: { currentPassword: PASSWORD } });
  expect((await admin.call(patchUser, "PATCH", "/x", { params: { userId: people.mate.publicId }, body: { status: "inactive" } })).status).toBe(200);
  expect(await t.db.select().from(jiraAccounts).where(eq(jiraAccounts.userId, people.mate.id))).toHaveLength(0);
});

it("보기 모드는 본인 계정에만 저장되고 첫 화면을 바꾼다", async () => {
  const mode = (c: typeof me, value: string) => c.call(putView, "PUT", "/x", { body: { mode: value } });
  expect((await mode(customer, "personal")).status).toBe(403);
  expect((await mode(admin, "team")).status).toBe(422);
  expect((await mode(admin, "personal")).body).toEqual({ mode: "personal", home: "/ops/my-work" });
  expect((await get(admin, session)).home).toBe("/ops/my-work");
  const again = await client({ ip: "198.51.100.234" }).call(login, "POST", "/x", { body: { email: "work-admin@example.test", password: PASSWORD } });
  expect(again.body.home).toBe("/ops/my-work");
  expect((await mode(admin, "workspace")).body.home).toBe("/ops/tickets");
});

it("mine 은 관리자에게도 구성원인 프로젝트만 준다", async () => {
  const names = async (path: string) => (await admin.call(projectList, "GET", path)).body.items.map((item: { name: string }) => item.name).sort();
  expect(await names("/x?active=true")).toEqual(["CLMS", "CLP", "남의 것"].sort());
  expect(await names("/x?active=true&mine=true")).toEqual([]);
  await t.db.insert(projectMembers).values({ projectId: clp.id, userId: people.admin.id, role: "member", addedBy: people.admin.id });
  expect(await names("/x?active=true&mine=true")).toEqual(["CLP"]);
});

it("프로젝트 연동 상태는 조직·프로젝트·본인 설정을 함께 준다", async () => {
  const read = (c: typeof me, projectId: string) => c.call(connections, "GET", "/x", { params: { projectId } });
  expect((await customer.call(connections, "GET", "/x", { params: { projectId: clp.publicId } })).status).toBe(403);
  expect((await read(admin, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
  expect((await read(admin, clms.publicId)).body).toEqual({
    github: { app: true, account: "demo", status: "active", allowed: 1, linked: 1 },
    jira: { site, keys: ["CL"], source: "settings" },
    me: { member: false, jira: false, github: null },
  });
  expect((await read(admin, clp.publicId)).body).toMatchObject({ github: { linked: 0 }, me: { member: true } });
});

it("내 업무에 내가 담당인 열린 티켓 수를 준다", async () => {
  expect((await get(admin, work)).openTickets).toBe(0);
});
