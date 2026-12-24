import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PATCH as patchCalendar } from "@/app/api/v1/admin/calendars/[calendarId]/route";
import { POST as createCalendar } from "@/app/api/v1/admin/calendars/route";
import { PUT as putOlaPolicies } from "@/app/api/v1/admin/config/ola-policies/route";
import { PATCH as patchPolicy } from "@/app/api/v1/admin/sla-policies/[policyId]/route";
import { POST as createPolicy } from "@/app/api/v1/admin/sla-policies/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { GET as getSla } from "@/app/api/v1/tickets/[ticketId]/sla/route";
import { customers, teams } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

/**
 * 목표가 캘린더로 닿을 수 있어야 한다(감사 12번, 코드·상태 정의서 14.1).
 * 예전에는 영업 구간이 아주 적은 캘린더에 긴 목표를 두면 기한 계산이 예외를 던져 그 고객사의 접수가 모두 500 으로 끝났다.
 */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.91" });
const customer = client({ ip: "198.51.100.92" });
let teamId = "";

const weekly = (minutes: number) => [[{ start: "09:00", end: `09:${String(minutes).padStart(2, "0")}` }], [], [], [], [], [], []];
const targets = (longest: number) => ({
  p1: { response: 10, resolution: 20 },
  p2: { response: 10, resolution: 20 },
  p3: { response: 10, resolution: 20 },
  p4: { response: 10, resolution: longest },
});

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "캘린더 시험 조직");
  const [c] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객사" }).returning();
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@cal.test", name: "관리자", password: PASSWORD, role: "admin" });
  await createHumanUser(t.db, { organizationId: org.id, email: "cust@cal.test", name: "고객", password: PASSWORD, role: "customer", customerId: c.id });
  const [team] = await t.db.insert(teams).values({ organizationId: org.id, name: "지원팀" }).returning();
  teamId = team.publicId;
  expect((await admin.call(login, "POST", "/api/v1/auth/login", { body: { email: "admin@cal.test", password: PASSWORD } })).status).toBe(200);
  expect((await customer.call(login, "POST", "/api/v1/auth/login", { body: { email: "cust@cal.test", password: PASSWORD } })).status).toBe(200);
});
afterAll(t.close);

describe("목표와 캘린더", () => {
  it("캘린더로 1년 안에 닿지 못하는 목표는 정책·캘린더를 저장할 때 거절하고, 접수는 계속 된다", async () => {
    // 일주일에 30분만 여는 캘린더
    const calendar = await admin.call(createCalendar, "POST", "/x", { body: { name: "주 30분", hours: weekly(30) } });
    expect(calendar.status).toBe(201);
    const calendarId = calendar.body.id as string;

    // 30일(43,200분) 목표는 1,440주가 걸린다.
    const tooLong = await admin.call(createPolicy, "POST", "/x", { body: { name: "닿지 않는 정책", calendarId, targets: targets(43_200) } });
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.error.fields).toEqual([{ field: "targets", code: "NOT_ALLOWED" }]);

    // 600분은 20주면 닿는다.
    const made = await admin.call(createPolicy, "POST", "/x", { body: { name: "기본", calendarId, targets: targets(600) } });
    expect(made.status).toBe(201);
    const widened = await admin.call(patchPolicy, "PATCH", "/x", { params: { policyId: made.body.id }, body: { expectedVersion: made.body.version, targets: targets(43_200) } });
    expect(widened.status).toBe(422);
    expect(widened.body.error.fields).toEqual([{ field: "targets", code: "NOT_ALLOWED" }]);

    // 캘린더를 주 5분으로 줄이면 600분 목표가 120주가 된다. 이 캘린더를 쓰는 활성 정책이 있어 거절한다.
    const shrunk = await admin.call(patchCalendar, "PATCH", "/x", { params: { calendarId }, body: { expectedVersion: calendar.body.version, hours: weekly(5) } });
    expect(shrunk.status).toBe(422);
    expect(shrunk.body.error.fields).toEqual([{ field: "hours", code: "NOT_ALLOWED" }]);
    const widenedHours = await admin.call(patchCalendar, "PATCH", "/x", { params: { calendarId }, body: { expectedVersion: calendar.body.version, hours: weekly(45) } });
    expect(widenedHours.status).toBe(200);

    // OLA 목표도 같은 기준이다.
    const ola = await admin.call(putOlaPolicies, "PUT", "/x", { body: { items: [{ teamId, targetMinutes: 43_200, calendarId, isActive: true }] } });
    expect(ola.status).toBe(422);
    expect(ola.body.error.fields).toEqual([{ field: "targetMinutes", code: "NOT_ALLOWED" }]);
    expect((await admin.call(putOlaPolicies, "PUT", "/x", { body: { items: [{ teamId, targetMinutes: 600, calendarId, isActive: true }] } })).status).toBe(200);

    // 이 정책으로 접수가 되고 기한이 붙는다.
    const created = await customer.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title: "접수가 됩니다", body: "확인해 주세요" }, headers: { "idempotency-key": `cal-key-${Date.now()}` } });
    expect(created.status).toBe(201);
    const sla = await admin.call(getSla, "GET", "/x", { params: { ticketId: created.body.id } });
    expect(sla.status).toBe(200);
    expect(sla.body.deadlines.length).toBeGreaterThan(0);
  });
});
