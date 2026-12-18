import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as listCalendars, POST as createCalendar } from "@/app/api/v1/admin/calendars/route";
import { PATCH as patchCalendar } from "@/app/api/v1/admin/calendars/[calendarId]/route";
import { POST as createPolicy } from "@/app/api/v1/admin/sla-policies/route";
import { PATCH as patchPolicy } from "@/app/api/v1/admin/sla-policies/[policyId]/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { PUT as setMembers } from "@/app/api/v1/projects/[projectId]/members/route";
import { GET as schedule } from "@/app/api/v1/projects/[projectId]/schedule/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { GET as queueSummary } from "@/app/api/v1/queue-summary/route";
import { PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { POST as addMessage } from "@/app/api/v1/tickets/[ticketId]/messages/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { GET as getSla } from "@/app/api/v1/tickets/[ticketId]/sla/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { customers, notifications, ticketEvents, userSessions, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { zonedInstant } from "@/server/services/business-time";
import { sweepSla } from "@/server/services/sla";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.81" });
const agent = client({ ip: "198.51.100.82" });
const customer = client({ ip: "198.51.100.83" });
const u: Record<string, typeof users.$inferSelect> = {};
let customerPublicId = "";
let calendarId = "";
let policy = { id: "", version: 0 };
let keyN = 0;

type C = ReturnType<typeof client>;
const at = (local: string) => new Date(zonedInstant(local.slice(0, 10), local.slice(11, 16), "Asia/Seoul"));
const setTo = (local: string) => t.advance(at(local).getTime() - t.app.now().getTime());
/** 실제 시계가 흐르므로 분 단위로 비교한다. */
const near = (iso: string | null, local: string) => expect(Math.abs(new Date(iso!).getTime() - at(local).getTime())).toBeLessThan(120_000);
const signIn = async (c: C, k: string) => expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@sla7.test`, password: PASSWORD } })).status).toBe(200);
/** 세션 시각은 DB 시계로 찍히므로, 시계를 크게 옮긴 뒤에는 새로 로그인하고 앱 시계로 맞춘다. */
const relogin = async () => {
  await t.db.delete(userSessions);
  await Promise.all([signIn(admin, "admin"), signIn(agent, "agent"), signIn(customer, "cust")]);
  await t.db.update(userSessions).set({ createdAt: t.app.now(), lastSeenAt: t.app.now() });
};
const sla = (c: C, id: string) => c.call(getSla, "GET", "/x", { params: { ticketId: id } });
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });
type DeadlineView = { kind: string; dueAt: string; warnAt: string; state: string; targetMinutes: number; pausedMinutes: number };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const byKind = (body: any, kind: string) => (body.deadlines as DeadlineView[]).find((d) => d.kind === kind)!;

const TARGETS = {
  p1: { response: 60, resolution: 240 },
  p2: { response: 120, resolution: 480 },
  p3: { response: 240, resolution: 960 },
  p4: { response: 480, resolution: 1920 },
};

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "SLA 조직");
  const [c] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객사" }).returning();
  customerPublicId = c.publicId;
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@sla7.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("lead", "agent", { allCustomers: true });
  await make("cust", "customer", { customerId: c.id });
  setTo("2026-12-10 10:00");
  await relogin();
});
afterAll(t.close);

describe("관리자 설정", () => {
  it("캘린더는 형식이 맞아야 저장하고, 정책은 범위마다 활성 하나다", async () => {
    const hours = [0, 1, 2, 3, 4].map(() => [{ start: "09:00", end: "18:00" }]).concat([[], []]);
    expect((await admin.call(createCalendar, "POST", "/x", { body: { name: "기본", hours: [[], [], [], [], [], [], []] } })).body.error.fields).toEqual([{ field: "hours", code: "NOT_ALLOWED" }]);
    expect((await admin.call(createCalendar, "POST", "/x", { body: { name: "기본", timezone: "Mars/Base", hours } })).body.error.fields).toEqual([{ field: "timezone", code: "NOT_ALLOWED" }]);
    const created = await admin.call(createCalendar, "POST", "/x", { body: { name: "기본", hours, holidays: [{ date: "2026-12-25", name: "성탄절" }] } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ timezone: "Asia/Seoul", holidays: [{ date: "2026-12-25", name: "성탄절" }], version: 1 });
    calendarId = created.body.id;
    const patched = await admin.call(patchCalendar, "PATCH", "/x", { params: { calendarId }, body: { expectedVersion: 1, holidays: [{ date: "2026-12-25", name: "성탄절" }, { date: "2027-01-01", name: "신정" }] } });
    expect(patched.body.holidays).toHaveLength(2);
    expect((await admin.call(patchCalendar, "PATCH", "/x", { params: { calendarId }, body: { expectedVersion: 1, name: "x" } })).status).toBe(409);
    expect((await agent.call(listCalendars, "GET", "/x")).status).toBe(403);

    const bad = await admin.call(createPolicy, "POST", "/x", { body: { name: "기본", calendarId, targets: { ...TARGETS, p1: { response: 300, resolution: 240 } } } });
    expect(bad.status).toBe(422);
    const made = await admin.call(createPolicy, "POST", "/x", { body: { name: "기본", calendarId, targets: TARGETS, escalationUserId: u.lead.publicId } });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ customer: null, warnPercent: 80, pauseOnWaiting: true, escalationUser: { name: "lead" }, isActive: true });
    policy = { id: made.body.id, version: made.body.version };
    const dup = await admin.call(createPolicy, "POST", "/x", { body: { name: "또 기본", calendarId, targets: TARGETS } });
    expect(dup.body.error.fields).toEqual([{ field: "customerId", code: "DUPLICATE" }]);
  });
});

describe("AC-12 영업 종료 직전 접수, 경고·초과, 답변 대기, 우선순위 변경", () => {
  let id = "";

  it("목요일 17:50 접수: 첫 응답은 금요일 12:50, 해결은 월요일 15:50까지(영업시간만 센다)", async () => {
    setTo("2026-12-10 17:50");
    const created = await customer.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "service_request", title: "급한 문의", body: "확인 부탁드립니다." }, headers: { "idempotency-key": `sla-key-${++keyN}-${Date.now()}` } });
    expect(created.status).toBe(201);
    id = created.body.id;
    const view = await sla(agent, id);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ policy: { id: policy.id, version: 1 }, timezone: "Asia/Seoul" });
    expect(byKind(view.body, "response")).toMatchObject({ targetMinutes: 240, state: "on_track" });
    near(byKind(view.body, "response").dueAt, "2026-12-11 12:50");
    near(byKind(view.body, "response").warnAt, "2026-12-11 12:02");
    near(byKind(view.body, "resolution").dueAt, "2026-12-14 15:50");
    expect((await sla(customer, id)).status).toBe(403);
    expect((await detail(agent, id)).body.sla).toMatchObject({ state: "on_track" });
    expect((await detail(customer, id)).body).not.toHaveProperty("sla");
  });

  it("경고 시각이 지나면 담당자 쪽과 에스컬레이션 대상에게 한 번 알리고, 운영 현황 숫자와 목록이 같다", async () => {
    setTo("2026-12-11 12:10");
    await relogin();
    expect((await sweepSla(t.app)).sent).toBe(1);
    expect((await sweepSla(t.app)).sent).toBe(0);
    const warned = await t.db.select().from(notifications).where(eq(notifications.kind, "sla_warning"));
    expect(warned.map((n) => n.userId)).toContain(u.lead.id);
    const summary = await agent.call(queueSummary, "GET", "/api/v1/queue-summary");
    expect(summary.body.now).toMatchObject({ slaWarning: 1, slaBreached: 0 });
    expect(summary.body.links.slaWarning).toContain("sla=warning");
    const list = await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&open=true&sla=warning");
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
    expect((await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&sla=late")).status).toBe(422);
  });

  it("기한이 지나면 초과를 한 번 알리고 내부 이력을 남긴다", async () => {
    setTo("2026-12-11 13:00");
    expect((await sweepSla(t.app)).sent).toBe(1);
    expect((await sweepSla(t.app)).sent).toBe(0);
    expect(await t.db.select().from(notifications).where(eq(notifications.kind, "sla_breached"))).not.toHaveLength(0);
    const events = await t.db.select().from(ticketEvents).where(eq(ticketEvents.kind, "sla_breached"));
    expect(events[0]).toMatchObject({ isPublic: false, detail: { deadline: "response" } });
    const summary = await agent.call(queueSummary, "GET", "/api/v1/queue-summary");
    expect(summary.body.now).toMatchObject({ slaWarning: 0, slaBreached: 1 });
    const list = await agent.call(listTickets, "GET", "/api/v1/tickets?scope=all&open=true&sla=breached");
    expect(list.body.items).toHaveLength(1);
    expect(byKind((await sla(agent, id)).body, "response").state).toBe("breached");
  });

  it("답변 대기는 해결 시계를 멈추고, 요청자가 답하면 멈춘 업무시간만큼 기한을 늦춘다", async () => {
    const v1 = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: id }, body: { expectedVersion: (await detail(agent, id)).body.version, assigneeId: u.agent.publicId } });
    const v2 = await move(agent, id, { action: "start", expectedVersion: v1.body.version });
    await move(agent, id, { action: "wait", expectedVersion: v2.body.version, message: "재현 절차를 알려 주세요." });
    let view = await sla(agent, id);
    expect(byKind(view.body, "response").state).toBe("met");
    expect(byKind(view.body, "resolution").state).toBe("paused");

    setTo("2026-12-16 10:00");
    await relogin();
    expect((await sweepSla(t.app)).sent).toBe(0);
    expect(byKind((await sla(agent, id)).body, "resolution").pausedMinutes).toBeGreaterThanOrEqual(1438);
    const replied = await customer.call(addMessage, "POST", "/x", { params: { ticketId: id }, body: { visibility: "public", body: "1. 로그인 2. 결제" }, headers: { "idempotency-key": `sla-key-reply-${Date.now()}` } });
    expect(replied.status).toBe(201);
    view = await sla(agent, id);
    const resolution = byKind(view.body, "resolution");
    expect(resolution.state).toBe("on_track");
    expect(Math.abs(resolution.pausedMinutes - 1440)).toBeLessThanOrEqual(2);
    // 960 + 1440 업무분: 목 10 + 금 540 + 월 540 + 화 540 + 수 540 = 2170, 나머지 230 → 목 12:50
    near(resolution.dueAt, "2026-12-17 12:50");
  });

  it("우선순위가 바뀌면 같은 시작·멈춘 시간으로 목표를 다시 계산하고, 해결하면 충족한다", async () => {
    const before = await detail(agent, id);
    const changed = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: id }, body: { expectedVersion: before.body.version, urgency: "high", impact: "medium" } });
    expect(changed.status).toBe(200);
    const priority = changed.body.classification.priority as "p1" | "p2" | "p3" | "p4";
    const resolution = byKind((await sla(agent, id)).body, "resolution");
    expect(resolution.targetMinutes).toBe(TARGETS[priority].resolution);
    if (priority === "p2") near(resolution.dueAt, "2026-12-16 13:50");

    const resolved = await move(agent, id, { action: "resolve", expectedVersion: changed.body.version, message: "수정했습니다." });
    expect(resolved.status).toBe(200);
    expect(byKind((await sla(agent, id)).body, "resolution").state).toBe("met");
    expect((await detail(agent, id)).body.sla).toEqual({ state: "met", dueAt: null });
    const summary = await agent.call(queueSummary, "GET", "/api/v1/queue-summary");
    expect(summary.body.now).toMatchObject({ slaWarning: 0, slaBreached: 0 });
  });

  it("고객사 정책이 있으면 그 정책을, 휴일은 건너뛰어 기한을 계산한다", async () => {
    const own = await admin.call(createPolicy, "POST", "/x", {
      body: { name: "고객사 전용", customerId: customerPublicId, calendarId, targets: { ...TARGETS, p3: { response: 120, resolution: 960 } }, warnPercent: 50 },
    });
    expect(own.status).toBe(201);
    setTo("2026-12-24 17:00");
    await relogin();
    const created = await customer.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "service_request", title: "연휴 전 문의", body: "확인 부탁드립니다." }, headers: { "idempotency-key": `sla-key-${++keyN}-${Date.now()}` } });
    const view = await sla(agent, created.body.id);
    expect(view.body.policy.id).toBe(own.body.id);
    near(byKind(view.body, "response").dueAt, "2026-12-28 10:00");
    // 정책을 바꿔도 이미 붙은 기한은 그대로다.
    const off = await admin.call(patchPolicy, "PATCH", "/x", { params: { policyId: own.body.id }, body: { expectedVersion: own.body.version, isActive: false } });
    expect(off.body.isActive).toBe(false);
    near(byKind((await sla(agent, created.body.id)).body, "response").dueAt, "2026-12-28 10:00");
  });
});

describe("AC-12 간트", () => {
  it("작업의 시작일·마감일·진척률이 간트에 같은 값으로 보이고, 날짜를 지우면 일정 미지정으로 돌아간다", async () => {
    const project = await admin.call(createProject, "POST", "/api/v1/projects", { body: { name: "포털 개편" }, headers: { "idempotency-key": `sla-key-${++keyN}-${Date.now()}` } });
    expect(project.status).toBe(201);
    const pid = project.body.id;
    expect((await admin.call(setMembers, "PUT", "/x", { params: { projectId: pid }, body: { members: [
      { userId: u.admin.publicId, role: "owner" }, { userId: u.agent.publicId, role: "member" },
    ] } })).status).toBe(200);
    const task = await admin.call(createTask, "POST", "/x", { params: { projectId: pid }, body: { title: "화면 설계" }, headers: { "idempotency-key": `sla-key-${++keyN}-${Date.now()}` } });
    expect(task.status).toBe(201);
    const range = "?from=2026-12-01&to=2027-01-31";
    let view = await agent.call(schedule, "GET", `/api/v1/projects/${pid}/schedule${range}`, { params: { projectId: pid } });
    expect(view.body.unscheduled.map((x: { id: string }) => x.id)).toEqual([task.body.id]);

    const tid = task.body.id;
    const wrong = await admin.call(patchTask, "PATCH", "/x", { params: { taskId: tid }, body: { expectedVersion: task.body.version, startDate: "2027-01-10", dueDate: "2027-01-05" } });
    expect(wrong.status).toBe(422);
    expect((await admin.call(patchTask, "PATCH", "/x", { params: { taskId: tid }, body: { expectedVersion: task.body.version, progress: 101 } })).status).toBe(422);
    const ok = await admin.call(patchTask, "PATCH", "/x", { params: { taskId: tid }, body: { expectedVersion: task.body.version, startDate: "2027-01-05", dueDate: "2027-01-10", progress: 40 } });
    expect(ok.status).toBe(200);
    view = await agent.call(schedule, "GET", `/api/v1/projects/${pid}/schedule${range}`, { params: { projectId: pid } });
    expect(view.body.tasks).toEqual([expect.objectContaining({ id: tid, startDate: "2027-01-05", dueDate: "2027-01-10", progress: 40 })]);
    expect(view.body.unscheduled).toEqual([]);

    const cleared = await admin.call(patchTask, "PATCH", "/x", { params: { taskId: tid }, body: { expectedVersion: ok.body.version, startDate: null, dueDate: null } });
    expect(cleared.status).toBe(200);
    view = await agent.call(schedule, "GET", `/api/v1/projects/${pid}/schedule${range}`, { params: { projectId: pid } });
    expect(view.body.tasks).toEqual([]);
    expect(view.body.unscheduled[0]).toMatchObject({ id: tid, progress: 40 });

    expect((await agent.call(schedule, "GET", `/api/v1/projects/${pid}/schedule?from=2027-01-10&to=2027-01-01`, { params: { projectId: pid } })).status).toBe(422);
    expect((await customer.call(schedule, "GET", `/api/v1/projects/${pid}/schedule`, { params: { projectId: pid } })).status).toBe(403);
  });
});
