import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getConfig, PUT as putConfig } from "@/app/api/v1/admin/config/request-forms/route";
import { POST as createForm } from "@/app/api/v1/admin/request-forms/route";
import { GET as catalog } from "@/app/api/v1/portal/catalog/route";
import { GET as getForm } from "@/app/api/v1/public/forms/[slug]/route";
import { GET as queueSummary } from "@/app/api/v1/queue-summary/route";
import { DELETE as deleteView, PATCH as patchView } from "@/app/api/v1/ticket-views/[viewId]/route";
import { GET as listViews, POST as createView } from "@/app/api/v1/ticket-views/route";
import { POST as bulk } from "@/app/api/v1/tickets/bulk-team-assignment/route";
import { GET as getTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { agentCustomerAccess, customers, serviceSubtypes, teamMembers, teams, ticketEvents, tickets, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
let n = 0;
const key = () => `m10-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.61" });
const agent = client({ ip: "198.51.100.62" });
const scoped = client({ ip: "198.51.100.63" });
const custA = client({ ip: "198.51.100.64" });
const custB = client({ ip: "198.51.100.65" });
const visitor = client({ ip: "198.51.100.66" });
const u: Record<string, typeof users.$inferSelect> = {};
const team: Record<string, string> = {};
let customerA = "";

type C = ReturnType<typeof client>;
const submit = (c: C, body: Record<string, unknown>) => c.call(createTicket, "POST", "/api/v1/tickets", { body, headers: { "idempotency-key": key() } });
const bugBody = { type: "bug", title: "버튼이 안 눌립니다", body: "저장 버튼", environment: "Chrome" };
/** 목록을 끝까지 넘겨 건수를 센다. */
async function countList(c: C, path: string) {
  let total = 0;
  let cursor: string | null = null;
  do {
    const url: string = `${path}${path.includes("?") ? "&" : "?"}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await c.call(listTickets, "GET", url);
    expect(page.status).toBe(200);
    total += page.body.items.length;
    cursor = page.body.nextCursor;
  } while (cursor);
  return total;
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "M10 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerA = a.publicId;
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m10.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("scoped", "agent");
  await make("custA", "customer", { customerId: a.id });
  await make("custB", "customer", { customerId: b.id });
  await t.db.insert(agentCustomerAccess).values({ organizationId: org.id, userId: u.scoped.id, customerId: a.id });
  for (const name of ["장애팀", "개발팀"]) {
    const [row] = await t.db.insert(teams).values({ organizationId: org.id, name }).returning();
    team[name] = row.publicId;
    await t.db.insert(teamMembers).values({ organizationId: org.id, teamId: row.id, userId: name === "장애팀" ? u.agent.id : u.scoped.id });
  }
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [scoped, "scoped"], [custA, "custA"], [custB, "custB"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m10.test`, password: PASSWORD } })).status).toBe(200);
  }
  void serviceSubtypes;
});
afterAll(t.close);

describe("AC-19 포털 진입점과 양식 설정", () => {
  it("고객 포털은 장애·개선·일반 문의 진입점을 보이고, 일반 문의는 서비스 요청·일반 문의로 접수된다", async () => {
    const view = await custA.call(catalog, "GET", "/x");
    expect(view.body.entries.map((e: { key: string }) => e.key)).toEqual(["incident", "improvement", "inquiry", "faq", "my_tickets"]);
    expect(view.body.entries[2]).toEqual({ key: "inquiry", type: "service_request", subtype: "inquiry" });
    expect(view.body.types.map((x: { type: string }) => x.type)).toContain("bug");
    const inquiry = await submit(custA, { type: "service_request", subtype: "inquiry", title: "계정 문의", body: "권한을 확인해 주세요" });
    expect(inquiry.status).toBe(201);
    expect(inquiry.body).toMatchObject({ type: "service_request", subtype: { code: "inquiry" } });
    const bad = await submit(custA, { type: "incident", subtype: "inquiry", title: "장애", body: "멈춤" });
    expect(bad.body.error.fields).toEqual([{ field: "subtype", code: "NOT_ALLOWED" }]);
  });

  it("관리자가 필수 항목·기본 팀·공개 범위를 바꾸면 새 양식과 서버 검증이 같은 값을 쓴다", async () => {
    expect((await agent.call(getConfig, "GET", "/x")).status).toBe(403);
    const current = await admin.call(getConfig, "GET", "/x");
    expect(current.body.version).toBe(1);
    expect(current.body.types.find((x: { type: string }) => x.type === "bug")).toMatchObject({ isActive: true, visibility: "public", requiredFields: [], allowedFields: ["environment", "reproSteps", "expectedResult"], defaultTeam: null });
    const types = (changes: Record<string, object>) =>
      current.body.types.map((x: { type: string; isActive: boolean; visibility: string; requiredFields: string[] }) => ({
        type: x.type,
        isActive: x.isActive,
        visibility: x.visibility,
        requiredFields: x.requiredFields,
        defaultTeamId: null,
        ...changes[x.type],
      }));
    const wrong = await admin.call(putConfig, "PUT", "/x", { body: { version: 1, types: types({ incident: { requiredFields: ["environment"] } }) } });
    expect(wrong.body.error.fields).toEqual([{ field: "requiredFields", code: "NOT_ALLOWED" }]);
    const saved = await admin.call(putConfig, "PUT", "/x", {
      body: { version: 1, types: types({ bug: { requiredFields: ["reproSteps"] }, incident: { defaultTeamId: team["장애팀"] }, improvement: { visibility: "portal" } }) },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.version).toBe(2);
    expect(saved.body.types.find((x: { type: string }) => x.type === "incident").defaultTeam).toEqual({ id: team["장애팀"], name: "장애팀" });
    expect((await admin.call(putConfig, "PUT", "/x", { body: { version: 1, types: types({}) } })).status).toBe(409);

    // 새 양식: 버그에 재현 단계가 필수로 보인다.
    const view = await custA.call(catalog, "GET", "/x");
    expect(view.body.configVersion).toBe(2);
    expect(view.body.types.find((x: { type: string }) => x.type === "bug").requiredFields).toEqual(["reproSteps"]);
    // 서버 검증도 같은 값을 쓴다.
    expect((await submit(custA, { ...bugBody, configVersion: 2 })).body.error.fields).toEqual([{ field: "reproSteps", code: "REQUIRED" }]);
    expect((await submit(custA, { ...bugBody, reproSteps: "1. 저장", configVersion: 1 })).status).toBe(409);
    expect((await submit(custA, { ...bugBody, reproSteps: "1. 저장", configVersion: 2 })).status).toBe(201);
    // 장애는 기본 팀으로 배정된다.
    const incident = await submit(custA, { type: "incident", title: "전체 장애", body: "접속 불가" });
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, incident.body.id));
    const [chosen] = await t.db.select().from(teams).where(eq(teams.id, row.teamId!));
    expect(chosen.name).toBe("장애팀");
  });

  it("비공개·꺼진 유형은 카탈로그와 공개 양식에 없고, 제출하면 거절된다. 직원은 그대로 접수한다", async () => {
    const form = await admin.call(createForm, "POST", "/x", { body: { slug: "m10-open", name: "공개 문의", customerId: customerA } });
    expect(form.status).toBe(201);
    const open = await visitor.call(getForm, "GET", "/f", { params: { slug: "m10-open" } });
    expect(open.body.types).toEqual(["incident", "bug", "service_request"]);
    expect(open.body.requiredFields.bug).toEqual(["reproSteps"]);

    const current = await admin.call(getConfig, "GET", "/x");
    const types = current.body.types.map((x: { type: string; isActive: boolean; visibility: string; requiredFields: string[]; defaultTeam: { id: string } | null }) => ({
      type: x.type,
      isActive: x.type === "incident" ? false : x.isActive,
      visibility: x.type === "improvement" ? "staff" : x.visibility,
      requiredFields: x.requiredFields,
      defaultTeamId: x.defaultTeam?.id ?? null,
    }));
    expect((await admin.call(putConfig, "PUT", "/x", { body: { version: current.body.version, types } })).status).toBe(200);
    const view = await custA.call(catalog, "GET", "/x");
    expect(view.body.entries.map((e: { key: string }) => e.key)).toEqual(["inquiry", "faq", "my_tickets"]);
    expect((await submit(custA, { type: "improvement", title: "개선", body: "제안", expectedResult: "빠르게" })).body.error.fields).toEqual([{ field: "type", code: "NOT_ALLOWED" }]);
    expect((await submit(custA, { type: "incident", title: "장애", body: "멈춤" })).status).toBe(422);
    const staffMade = await submit(agent, { type: "improvement", title: "내부 개선", body: "제안", customerId: customerA });
    expect(staffMade.status).toBe(201);
    expect((await agent.call(catalog, "GET", "/x")).body.entries.map((e: { key: string }) => e.key)).toEqual(["incident", "improvement", "inquiry", "faq", "my_tickets"]);
  });
});

describe("AC-20 저장 보기와 일괄 배정", () => {
  let teamViewId = "";

  it("개인 보기와 팀 보기를 저장하고, 실행 결과는 보는 사람의 권한을 따른다", async () => {
    // 고객 B의 티켓도 하나 둔다(범위 담당자는 볼 수 없다).
    expect((await submit(custB, { type: "service_request", title: "B 문의", body: "확인 부탁" })).status).toBe(201);
    const personal = await agent.call(createView, "POST", "/x", { body: { name: "열린 문의", filters: { open: true, type: ["service_request"] } } });
    expect(personal.status).toBe(201);
    expect(personal.body).toMatchObject({ scope: "personal", team: null, canEdit: true });
    expect((await agent.call(createView, "POST", "/x", { body: { name: "열린 문의", filters: {} } })).body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
    expect((await agent.call(createView, "POST", "/x", { body: { name: "틀린 조건", filters: { status: ["nope"] } } })).status).toBe(422);
    expect((await agent.call(createView, "POST", "/x", { body: { name: "남의 팀", teamId: team["개발팀"], filters: {} } })).status).toBe(403);
    const teamView = await scoped.call(createView, "POST", "/x", { body: { name: "개발팀 열린 건", teamId: team["개발팀"], filters: { open: true } } });
    expect(teamView.status).toBe(201);
    teamViewId = teamView.body.id;

    expect((await agent.call(listViews, "GET", "/x")).body.map((v: { name: string }) => v.name)).toEqual(["열린 문의"]);
    expect((await scoped.call(listViews, "GET", "/x")).body.map((v: { name: string }) => v.name)).toEqual(["개발팀 열린 건"]);
    const adminViews = (await admin.call(listViews, "GET", "/x")).body;
    expect(adminViews).toEqual([expect.objectContaining({ name: "개발팀 열린 건", scope: "team", canEdit: true })]);
    expect((await agent.call(patchView, "PATCH", "/x", { params: { viewId: teamViewId }, body: { expectedVersion: 1, name: "x" } })).status).toBe(404);

    // 같은 조건이라도 권한에 따라 결과가 다르다.
    const path = "/api/v1/tickets?scope=all&open=true&type=service_request";
    const all = await countList(agent, path);
    const mine = await countList(scoped, path);
    expect(all).toBeGreaterThan(mine);
    expect(mine).toBeGreaterThan(0);

    const renamed = await scoped.call(patchView, "PATCH", "/x", { params: { viewId: teamViewId }, body: { expectedVersion: 1, name: "개발팀 보기" } });
    expect(renamed.body).toMatchObject({ name: "개발팀 보기", version: 2 });
    expect((await scoped.call(patchView, "PATCH", "/x", { params: { viewId: teamViewId }, body: { expectedVersion: 1, name: "y" } })).status).toBe(409);
    expect((await agent.call(deleteView, "DELETE", "/x", { params: { viewId: personal.body.id } })).status).toBe(204);
  });

  it("권한과 버전이 다른 티켓을 한꺼번에 배정하면 건별 성공·실패를 돌려주고, 성공한 건만 이력에 남는다", async () => {
    const page = await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&open=true&limit=100");
    const items = page.body.items as { id: string; version: number; customer: { id: string } | null }[];
    const visibleToScoped = items.filter((i) => i.customer?.id === customerA).slice(0, 2);
    const hidden = items.find((i) => i.customer && i.customer.id !== customerA)!;
    const [ok, stale] = visibleToScoped;
    const result = await scoped.call(bulk, "POST", "/x", {
      body: {
        teamId: team["개발팀"],
        items: [
          { ticketId: ok.id, expectedVersion: ok.version },
          { ticketId: stale.id, expectedVersion: stale.version + 5 },
          { ticketId: hidden.id, expectedVersion: hidden.version },
        ],
      },
    });
    expect(result.status).toBe(200);
    expect(result.body.results).toEqual([
      { ticketId: ok.id, status: "assigned", version: ok.version + 1 },
      { ticketId: stale.id, status: "failed", error: { code: "VERSION_CONFLICT" } },
      { ticketId: hidden.id, status: "failed", error: { code: "RESOURCE_NOT_FOUND" } },
    ]);
    expect(result.body.summary).toEqual({ assigned: 1, unchanged: 0, failed: 2 });
    const again = await scoped.call(bulk, "POST", "/x", { body: { teamId: team["개발팀"], items: [{ ticketId: ok.id, expectedVersion: ok.version + 1 }] } });
    expect(again.body.results[0].status).toBe("unchanged");
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ok.id));
    const assigned = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, row.id), eq(ticketEvents.kind, "assigned")));
    expect(assigned.length).toBeGreaterThan(0);
    const [staleRow] = await t.db.select().from(tickets).where(eq(tickets.publicId, stale.id));
    expect(staleRow.version).toBe(stale.version);
    expect((await scoped.call(bulk, "POST", "/x", { body: { teamId: team["개발팀"], items: [{ ticketId: ok.id, expectedVersion: 1 }, { ticketId: ok.id, expectedVersion: 1 }] } })).status).toBe(422);
    expect((await custA.call(bulk, "POST", "/x", { body: { teamId: team["개발팀"], items: [{ ticketId: ok.id, expectedVersion: 1 }] } })).status).toBe(403);
    expect((await scoped.call(getTicket, "GET", "/x", { params: { ticketId: ok.id } })).body.team).toMatchObject({ name: "개발팀" });
  });
});

describe("AC-21 운영 요약", () => {
  it("미배정·답변 대기·SLA 초과 숫자는 같은 링크로 연 목록의 건수와 같고, 권한 범위별로 다르다", async () => {
    for (const c of [admin, scoped]) {
      const summary = await c.call(queueSummary, "GET", "/x");
      expect(summary.status).toBe(200);
      for (const k of ["unassigned", "waiting", "slaBreached"] as const) {
        const link: string = summary.body.links[k];
        const path = `/api/v1${link.replace(/^\/tickets/, "/tickets")}${link.includes("scope=") ? "" : "&scope=all"}`;
        expect(await countList(c, path)).toBe(summary.body.now[k]);
      }
    }
    const a = await admin.call(queueSummary, "GET", "/x");
    const s = await scoped.call(queueSummary, "GET", "/x");
    expect(a.body.now.open).toBeGreaterThan(s.body.now.open);
  });
});
