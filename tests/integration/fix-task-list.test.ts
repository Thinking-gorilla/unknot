import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as listTasks } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { projects, tasks } from "@/server/db/schema";
import { OPERATIONS } from "@/server/openapi/registry";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { TASK_LIST_MAX } from "@/server/services/projects";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

/** 작업이 상한을 넘어도 남은 일은 빠지지 않고, 잘렸다고 알린다(API 명세 13장). */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.91" });
let projectId = "";
let projectKey = 0;
let userId = 0;

const list = async () => {
  const reply = await admin.call(listTasks, "GET", "/x", { params: { projectId } });
  expect(reply.status).toBe(200);
  const schema = OPERATIONS.find((o) => o.operationId === "listTasks")!.responses[200].schema!;
  expect(schema.safeParse(reply.body).error?.issues ?? []).toEqual([]);
  return reply.body as { items: { title: string; status: string }[]; truncated: boolean };
};

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "목록 시험 조직");
  userId = (await createHumanUser(t.db, { organizationId: org.id, email: "admin@list.test", name: "관리자", password: PASSWORD, role: "admin" })).id;
  const [project] = await t.db.insert(projects).values({ organizationId: org.id, name: "큰 프로젝트" }).returning();
  projectId = project.publicId;
  projectKey = project.id;
  expect((await admin.call(login, "POST", "/x", { body: { email: "admin@list.test", password: PASSWORD } })).status).toBe(200);
});
afterAll(() => t.close());

describe("작업 목록의 상한", () => {
  it("상한까지는 모두 주고, 넘으면 끝난 작업부터 뺀다", async () => {
    const done = Array.from({ length: TASK_LIST_MAX - 1 }, (_, i) => ({ projectId: projectKey, title: `끝난 작업 ${i}`, status: "done" as const, progress: 100, createdBy: userId }));
    await t.db.insert(tasks).values(done);
    await t.db.insert(tasks).values({ projectId: projectKey, title: "남은 일", status: "todo", createdBy: userId });
    const full = await list();
    expect(full.items).toHaveLength(TASK_LIST_MAX);
    expect(full.truncated).toBe(false);

    await t.db.insert(tasks).values({ projectId: projectKey, title: "하는 중", status: "in_progress", createdBy: userId });
    const cut = await list();
    expect(cut.items).toHaveLength(TASK_LIST_MAX);
    expect(cut.truncated).toBe(true);
    expect(cut.items.slice(0, 2).map((item) => item.title)).toEqual(["하는 중", "남은 일"]);
    expect((await t.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, projectKey))).length).toBe(TASK_LIST_MAX + 1);
  });
});
