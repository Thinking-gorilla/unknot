import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as assigneesRoute } from "@/app/api/v1/projects/[projectId]/jira-issues/assignees/route";
import { POST as importRoute } from "@/app/api/v1/projects/[projectId]/jira-issues/import/route";
import { GET as issuesRoute } from "@/app/api/v1/projects/[projectId]/jira-issues/route";
import { POST as describeRoute } from "@/app/api/v1/tasks/[taskId]/jira-description/route";
import { GET as statusRoute } from "@/app/api/v1/tasks/[taskId]/jira-status/route";
import { projectMembers, projects, tasks, taskSources } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { linkJira } from "../helpers/jira";

/** Jira 이슈 가져오기(API 명세 27장). Jira는 가짜로 받는다. */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const member = client({ ip: "198.51.100.220" });
const outsider = client({ ip: "198.51.100.221" });
const site = "https://demo.atlassian.net";
let project = { id: 0, publicId: "" };
let bare = { id: 0, publicId: "" };

const raw = (key: string, category = "new") => ({ key, fields: { summary: key + " 제목", issuetype: { name: "버그" }, assignee: null, status: { name: category, statusCategory: { key: category } } } });
const store = new Map([["CL-1", "new"], ["CL-2", "indeterminate"], ["CL-3", "done"], ["SECRET-1", "new"]]);
const remote = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
  const url = new URL(input);
  if (url.pathname.endsWith("/bulkfetch")) {
    const { issueIdsOrKeys } = JSON.parse(String(init?.body)) as { issueIdsOrKeys: string[] };
    return Response.json({ issues: issueIdsOrKeys.filter((key) => store.has(key)).map((key) => raw(key, store.get(key))) });
  }
  if (url.pathname.endsWith("/search/jql")) return Response.json({ issues: [raw("CL-1"), raw("CL-2", "indeterminate"), raw("SECRET-1")], nextPageToken: url.searchParams.get("nextPageToken") ? undefined : "next" });
  if (url.pathname.endsWith("/multiProjectSearch")) return Response.json([{ accountId: "5b:1", displayName: "담당" }]);
  throw Error("예상하지 않은 요청 " + input);
});
const jql = () => new URL(remote.mock.calls.at(-1)![0]).searchParams.get("jql");
const list = (who: typeof member, query = "", id = project.publicId) => who.call(issuesRoute, "GET", `/projects/${id}/jira-issues${query}`, { params: { projectId: id } });
const bring = (who: typeof member, keys: string[]) => who.call(importRoute, "POST", `/projects/${project.publicId}/jira-issues/import`, { params: { projectId: project.publicId }, body: { keys } });

beforeAll(async () => {
  await resetDb(t.db);
  vi.stubGlobal("fetch", remote);
  t.app.env = { ...t.app.env, JIRA_URL: site, JIRA_EMAIL: "bot@example.test", JIRA_TOKEN: "x" };
  const org = await createOrganization(t.db, "가져오기 시험");
  const base = { organizationId: org.id, password: PASSWORD, role: "agent" as const };
  const user = await createHumanUser(t.db, { ...base, email: "jira-member@example.test", name: "구성원" });
  await linkJira(t.app, user.id, site, "member");
  await createHumanUser(t.db, { ...base, email: "jira-other@example.test", name: "밖" });
  [project, bare] = await t.db.insert(projects).values([{ organizationId: org.id, name: "CLMS", jiraKeys: ["CL"] }, { organizationId: org.id, name: "CLP" }]).returning();
  await t.db.insert(projectMembers).values([project, bare].map((p) => ({ projectId: p.id, userId: user.id, role: "member" as const, addedBy: user.id })));
  for (const [who, email] of [[member, "jira-member@example.test"], [outsider, "jira-other@example.test"]] as const) {
    expect((await who.call(login, "POST", "/auth/login", { body: { email, password: PASSWORD } })).status).toBe(200);
  }
});
beforeEach(() => void remote.mockClear());
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

it("구성원만 쓰고, 키를 고르지 않은 프로젝트에서는 설정을 안내한다", async () => {
  expect([403, 404]).toContain((await list(outsider)).status);
  expect([403, 404]).toContain((await bring(outsider, ["CL-1"])).status);
  expect((await list(member, "", bare.publicId)).body.error.code).toBe("JIRA_NOT_CONFIGURED");
  expect(remote).not.toHaveBeenCalled();
});

it("허용한 Jira 프로젝트만 찾고, 입력이 질의를 바꾸지 못한다", async () => {
  const page = (await list(member)).body;
  expect(page.items.map((item: { key: string }) => item.key)).toEqual(["CL-1", "CL-2"]);
  expect(page.nextCursor).toBe("next");
  expect(jql()).toBe('project in ("CL") AND statusCategory != 3 ORDER BY updated DESC');
  await list(member, "?" + new URLSearchParams({ q: '견적" OR project = SECRET', status: "all", assignee: "5b:1" }));
  expect(jql()).toBe('project in ("CL") AND assignee = "5b:1" AND summary ~ "견적* OR* project* SECRET*" ORDER BY updated DESC');
  expect((await list(member, "?" + new URLSearchParams({ assignee: 'x" OR 1' }))).status).toBe(422);
  expect((await list(member, "?status=nope")).status).toBe(422);
  expect((await list(member, "?cursor=next")).body.nextCursor).toBeNull();
  remote.mockClear();
  expect((await list(member, "?q=secret-1")).body.items).toEqual([]);
  expect(remote).not.toHaveBeenCalled();
  expect((await list(member, "?q=cl-3")).body.items[0]).toMatchObject({ key: "CL-3", category: "done", taskId: null });
  expect((await member.call(assigneesRoute, "GET", "/x", { params: { projectId: project.publicId } })).body.items).toEqual([{ id: "5b:1", name: "담당" }]);
});

it("설명을 글로 가져오고, 비어 있는 작업 설명만 뒤에 채운다", async () => {
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const described = (text?: string) => remote.mockImplementationOnce(async (_url, init) => {
    expect(JSON.parse(String(init?.body)).fields).toContain("description");
    const issue = raw("CL-9");
    return Response.json({ issues: [{ ...issue, fields: { ...issue.fields, description: text ? { type: "doc", content: [paragraph(text), { type: "mediaSingle", content: [{ type: "media" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph("견적 저장")] }] }] } : null } }] });
  });
  described();
  const { taskId } = (await bring(member, ["CL-9"])).body.created[0];
  const read = async () => (await t.db.select().from(tasks).where(eq(tasks.publicId, taskId)))[0];
  expect((await read()).description).toBeNull();
  const fill = (who: typeof member, expectedVersion: number) => who.call(describeRoute, "POST", "/x", { params: { taskId }, body: { expectedVersion } });
  expect((await fill(outsider, 1)).status).toBe(404);
  expect((await fill(member, 7)).body.error.code).toBe("VERSION_CONFLICT");
  described();
  expect((await fill(member, 1)).body).toMatchObject({ version: 1, description: null });
  described("저장하면 오류가 납니다");
  expect((await fill(member, 1)).body).toMatchObject({ version: 2, description: "저장하면 오류가 납니다\n[첨부]\n- 견적 저장" });
  expect((await fill(member, 2)).body.error.code).toBe("INVALID_TRANSITION");
  await t.db.delete(taskSources).where(eq(taskSources.taskId, (await read()).id));
  await t.db.delete(tasks).where(eq(tasks.publicId, taskId));
});
it("이슈마다 작업을 만들고, 다시 가져와도 늘지 않으며, 상태는 읽기만 한다", async () => {
  const first = (await bring(member, ["CL-1", "CL-2", "CL-3", "CL-404", "SECRET-1"])).body;
  expect(first.created.map((item: { key: string }) => item.key)).toEqual(["CL-1", "CL-2", "CL-3"]);
  expect(first).toMatchObject({ skipped: [], failed: ["CL-404", "SECRET-1"] });
  const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id)).orderBy(tasks.id);
  expect(rows.map((row) => [row.title, row.status, row.progress, row.cycleId])).toEqual([["CL-1 제목", "todo", 0, null], ["CL-2 제목", "in_progress", 0, null], ["CL-3 제목", "done", 100, null]]);

  // 동시에 눌러도 이슈 하나에 작업 하나다.
  const again = await Promise.all([bring(member, ["CL-1"]), bring(member, ["CL-1"])]);
  expect(again.map((reply) => reply.body.skipped)).toEqual([["CL-1"], ["CL-1"]]);
  store.set("CL-5", "new");
  const race = await Promise.all([bring(member, ["CL-5"]), bring(member, ["CL-5"])]);
  expect(race.flatMap((reply) => reply.body.created)).toHaveLength(1);
  expect(race.flatMap((reply) => reply.body.skipped)).toEqual(["CL-5"]);
  expect((await list(member)).body.items[0].taskId).toBe(rows[0].publicId);

  store.set("CL-1", "done");
  const status = await member.call(statusRoute, "GET", "/x", { params: { taskId: rows[0].publicId } });
  expect(status.body.items).toMatchObject([{ key: "CL-1", category: "done" }]);
  expect((await t.db.select().from(tasks).where(eq(tasks.id, rows[0].id)))[0].status).toBe("todo");
  remote.mockImplementationOnce(async () => new Response(null, { status: 401 }));
  expect((await list(member)).body.error.code).toBe("JIRA_ACCOUNT_REJECTED");
  remote.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  expect((await list(member)).body.error.code).toBe("ISSUE_LOOKUP_FAILED");
});
