import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as mapping, PUT as updateMapping } from "@/app/api/v1/admin/customers/[customerId]/projects/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as project } from "@/app/api/v1/projects/[projectId]/route";
import { PUT as members } from "@/app/api/v1/projects/[projectId]/members/route";
import { GET as projects, POST as createProject } from "@/app/api/v1/projects/route";
import { POST as form } from "@/app/api/v1/admin/request-forms/route";
import { POST as publicSubmit } from "@/app/api/v1/public/forms/[slug]/submissions/route";
import { GET as detail } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as portalSubmit } from "@/app/api/v1/tickets/route";
import { customers, tickets } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const password = "correct horse battery 9";
const admin = client({ ip: "198.51.100.11" });
const agent = client({ ip: "198.51.100.12" });
const customer = client({ ip: "198.51.100.13" });
const visitor = client({ ip: "198.51.100.14" });
let customerId: string;
let adminId: string;
let agentId: string;
let first: string;
let second: string;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "권한 QA");
  const [company] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객사" }).returning();
  customerId = company.publicId;
  const a = await createHumanUser(t.db, { organizationId: org.id, email: "admin@access.test", name: "관리자", password, role: "admin" });
  const b = await createHumanUser(t.db, { organizationId: org.id, email: "agent@access.test", name: "담당자", password, role: "agent", allCustomers: true });
  await createHumanUser(t.db, { organizationId: org.id, email: "customer@access.test", name: "고객", password, role: "customer", customerId: company.id });
  adminId = a.publicId;
  agentId = b.publicId;
  for (const [account, email] of [[admin, a.email], [agent, b.email], [customer, "customer@access.test"]] as const) {
    expect((await account.call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  }
  const one = await admin.call(createProject, "POST", "/api/v1/projects", { body: { name: "첫 프로젝트" } });
  const two = await admin.call(createProject, "POST", "/api/v1/projects", { body: { name: "둘째 프로젝트" } });
  expect(one.status).toBe(201);
  expect(two.status).toBe(201);
  first = one.body.id;
  second = two.body.id;
});
afterAll(t.close);

describe("프로젝트 접근", () => {
  it("참여 프로젝트만 담당자 목록과 상세에 나오고 관리자는 전체를 조회한다", async () => {
    const path = "/api/v1/projects";
    expect((await agent.call(projects, "GET", path)).body.items).toEqual([]);
    expect((await admin.call(projects, "GET", path)).body.items).toHaveLength(2);
    expect((await customer.call(projects, "GET", path)).status).toBe(404);

    const params = { projectId: first };
    const base = [{ userId: adminId, role: "owner" }];
    const granted = await admin.call(members, "PUT", `${path}/${first}/members`, {
      params, body: { members: [...base, { userId: agentId, role: "member" }] },
    });
    expect(granted.status).toBe(200);
    expect((await agent.call(projects, "GET", path)).body.items.map(({ id }: { id: string }) => id)).toEqual([first]);
    expect((await agent.call(project, "GET", `${path}/${first}`, { params })).status).toBe(200);
    expect((await agent.call(project, "GET", `${path}/${second}`, { params: { projectId: second } })).status).toBe(404);
    expect((await admin.call(members, "PUT", `${path}/${first}/members`, { params, body: { members: base } })).status).toBe(200);
    expect((await agent.call(project, "GET", `${path}/${first}`, { params })).status).toBe(404);
  });

  it("고객사의 단일 매칭은 포털과 공개 양식에 적용되고 복수 매칭은 수동 분류로 남는다", async () => {
    const path = `/api/v1/admin/customers/${customerId}/projects`;
    const params = { customerId };
    const set = (projectIds: string[], expectedProjectIds: string[]) =>
      admin.call(updateMapping, "PUT", path, { params, body: { projectIds, expectedProjectIds } });

    expect((await customer.call(mapping, "GET", path, { params })).status).toBe(403);
    expect((await agent.call(updateMapping, "PUT", path, { params, body: { projectIds: [first], expectedProjectIds: [] } })).status).toBe(403);
    expect((await set([first], [])).status).toBe(200);
    expect((await set([second], [])).status).toBe(409);
    expect((await admin.call(mapping, "GET", path, { params })).body.items).toEqual([{ id: first, name: "첫 프로젝트", isActive: true }]);

    const submit = (key: string) => customer.call(portalSubmit, "POST", "/api/v1/tickets", {
      headers: { "idempotency-key": key }, body: { type: "service_request", title: key, body: "매칭 확인" },
    });
    const one = await submit("portal-project-mapping-one");
    expect(one.status).toBe(201);
    const [firstRow] = await t.db.select().from(tickets).where(eq(tickets.publicId, one.body.id));
    expect(firstRow.projectId).not.toBeNull();

    const slug = "project-access-test";
    const created = await admin.call(form, "POST", "/api/v1/admin/request-forms", { body: { name: "공개 요청", slug, customerId } });
    expect(created.status).toBe(201);
    const publicTicket = await visitor.call(publicSubmit, "POST", `/api/v1/public/forms/${slug}/submissions`, {
      params: { slug }, headers: { "idempotency-key": "public-project-mapping-one" },
      body: { type: "service_request", title: "비로그인 매칭 요청", body: "매칭 확인", email: "guest@access.test", formVersion: created.body.version, botToken: "human" },
    });
    expect(publicTicket.status).toBe(201);
    const [publicRow] = await t.db.select().from(tickets).where(eq(tickets.title, "비로그인 매칭 요청"));
    expect(publicRow.projectId).toBe(firstRow.projectId);
    expect(publicRow.requesterUserId).toBeNull();

    expect((await set([first, second], [first])).status).toBe(200);
    const two = await submit("portal-project-mapping-two");
    expect(two.status).toBe(201);
    const [secondRow] = await t.db.select().from(tickets).where(eq(tickets.publicId, two.body.id));
    expect(secondRow.projectId).toBeNull();
    const ticketParams = { ticketId: two.body.id };
    expect((await agent.call(detail, "GET", "/x", { params: ticketParams })).body.intakeProjectIds).toEqual([]);
    const assigned = await admin.call(members, "PUT", "/x", {
      params: { projectId: first }, body: { members: [{ userId: adminId, role: "owner" }, { userId: agentId, role: "member" }] },
    });
    expect(assigned.status).toBe(200);
    expect((await agent.call(detail, "GET", "/x", { params: ticketParams })).body.intakeProjectIds).toEqual([first]);
    expect((await customer.call(detail, "GET", "/x", { params: ticketParams })).body).not.toHaveProperty("intakeProjectIds");
  });
});
