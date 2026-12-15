import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as archiveChannelRoute } from "@/app/api/v1/admin/notification-channels/[id]/archive/route";
import { GET as channelDeliveriesRoute } from "@/app/api/v1/admin/notification-channels/[id]/deliveries/route";
import { PATCH as patchChannel } from "@/app/api/v1/admin/notification-channels/[id]/route";
import { POST as testChannelRoute } from "@/app/api/v1/admin/notification-channels/[id]/test/route";
import { GET as listChannelsRoute, POST as createChannelRoute } from "@/app/api/v1/admin/notification-channels/route";
import { GET as operations } from "@/app/api/v1/admin/operations/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { POST as archiveTemplateRoute } from "@/app/api/v1/reply-templates/[id]/archive/route";
import { POST as restoreTemplateRoute } from "@/app/api/v1/reply-templates/[id]/restore/route";
import { PATCH as patchTemplate } from "@/app/api/v1/reply-templates/[id]/route";
import { GET as listTemplatesRoute, POST as createTemplateRoute } from "@/app/api/v1/reply-templates/route";
import { GET as exportReport } from "@/app/api/v1/reports/service/export/route";
import { GET as report } from "@/app/api/v1/reports/service/route";
import { POST as renderRoute } from "@/app/api/v1/tickets/[ticketId]/reply-templates/[id]/render/route";
import { PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import {
  agentCustomerAccess,
  apiTokens,
  auditLogs,
  businessCalendars,
  channelDeliveries,
  customers,
  notificationChannels,
  projects,
  slaPolicies,
  teams,
  ticketDeadlines,
  tickets,
  userSessions,
  type users,
} from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { cleanupChannelDeliveries, deliverChannel, dispatchChannels, signChannelBody } from "@/server/services/channels";
import { sweepSla } from "@/server/services/sla";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";

/** AC-29 서비스 리포트, AC-30 답변 템플릿, AC-31 외부 알림 채널(TEST-ACCEPTANCE §21). */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.130" });
const agent = client({ ip: "198.51.100.131" }); // 모든 고객사
const agentA = client({ ip: "198.51.100.132" }); // 고객사 A만
const custA = client({ ip: "198.51.100.133" });
const custB = client({ ip: "198.51.100.134" });
const u: Record<string, typeof users.$inferSelect> = {};
const tk: Record<string, { id: number; publicId: string; number: number; title: string }> = {};
let orgId = 0;
let teamX = { id: 0, publicId: "" };
let teamY = { id: 0, publicId: "" };
let customerA = "";
let projectP = { id: 0, publicId: "" };
let token = "";
let n = 0;
const key = () => `m13-key-${++n}-${Date.now()}`;

type C = ReturnType<typeof client>;
/** 조직 시간대(Asia/Seoul)의 시각. */
const kst = (local: string) => new Date(`${local.replace(" ", "T")}:00+09:00`);
const getReport = (c: C, q: string) => c.call(report, "GET", `/api/v1/reports/service?${q}`);

async function newTicket(c: C, title: string) {
  const created = await c.call(createTicket, "POST", "/api/v1/tickets", {
    body: { type: "bug", title, body: "화면이 멈춥니다.", reproSteps: "1. 접속", expectedResult: "정상 표시" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, created.body.id));
  return { id: row.id, publicId: row.publicId, number: row.number, title: row.title };
}

/** 리포트용 시각을 직접 넣는다. 기한은 접수 때 붙은 행을 고친다. */
async function shape(
  ref: { id: number },
  o: {
    created: string;
    responded?: string;
    resolved?: string;
    reopen?: number;
    teamId?: number | null;
    deadlines?: { response?: { due: string; met?: string; breached?: string }; resolution?: { due: string; met?: string; breached?: string } };
  },
) {
  await t.db
    .update(tickets)
    .set({
      createdAt: kst(o.created),
      firstResponseAt: o.responded ? kst(o.responded) : null,
      resolvedAt: o.resolved ? kst(o.resolved) : null,
      status: o.resolved ? "resolved" : o.responded ? "in_progress" : "new",
      reopenCount: o.reopen ?? 0,
      teamId: o.teamId ?? null,
    })
    .where(eq(tickets.id, ref.id));
  for (const kind of ["response", "resolution"] as const) {
    const d = o.deadlines?.[kind];
    if (!d) continue;
    await t.db
      .update(ticketDeadlines)
      .set({ dueAt: kst(d.due), warnAt: kst(d.due), metAt: d.met ? kst(d.met) : null, breachedAt: d.breached ? kst(d.breached) : null })
      .where(and(eq(ticketDeadlines.ticketId, ref.id), eq(ticketDeadlines.kind, kind)));
  }
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "M13 조직");
  orgId = org.id;
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerA = a.publicId;
  u.admin = await createHumanUser(t.db, { organizationId: org.id, email: "admin@m13.test", name: "관리자", password: PASSWORD, role: "admin" });
  u.agent = await createHumanUser(t.db, { organizationId: org.id, email: "agent@m13.test", name: "김담당", password: PASSWORD, role: "agent", allCustomers: true });
  u.agentA = await createHumanUser(t.db, { organizationId: org.id, email: "agenta@m13.test", name: "이담당", password: PASSWORD, role: "agent", allCustomers: false });
  await t.db.insert(agentCustomerAccess).values({ organizationId: org.id, userId: u.agentA.id, customerId: a.id });
  u.custA = await createHumanUser(t.db, { organizationId: org.id, email: "custa@m13.test", name: "박고객", password: PASSWORD, role: "customer", customerId: a.id });
  u.custB = await createHumanUser(t.db, { organizationId: org.id, email: "custb@m13.test", name: "최고객", password: PASSWORD, role: "customer", customerId: b.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [agentA, "agenta"], [custA, "custa"], [custB, "custb"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m13.test`, password: PASSWORD } })).status).toBe(200);
  }
  [teamX, teamY] = await t.db.insert(teams).values([{ organizationId: org.id, name: "지원팀" }, { organizationId: org.id, name: "개발지원팀" }]).returning();
  const [project] = await t.db.insert(projects).values({ organizationId: org.id, name: "P 서비스" }).returning();
  projectP = project;
  // 접수 때 기한이 붙도록 상시 캘린더와 기본 정책을 둔다.
  const [calendar] = await t.db
    .insert(businessCalendars)
    .values({ organizationId: org.id, name: "상시", hours: Array.from({ length: 7 }, () => [{ start: "00:00", end: "24:00" }]) })
    .returning();
  const targets = { p1: { response: 60, resolution: 240 }, p2: { response: 120, resolution: 480 }, p3: { response: 120, resolution: 480 }, p4: { response: 480, resolution: 1920 } };
  await t.db.insert(slaPolicies).values({ organizationId: org.id, name: "기본", calendarId: calendar.id, targets });

  token = `unk_${randomBytes(24).toString("hex")}`;
  await t.db.insert(apiTokens).values({
    organizationId: org.id,
    userId: u.agent.id,
    name: "m13",
    tokenPrefix: token.slice(0, 12),
    tokenHash: createHash("sha256").update(token).digest("hex"),
    scopes: ["tickets:read"],
    expiresAt: new Date(Date.now() + 86_400_000),
    createdBy: u.agent.id,
  });

  tk.t1 = await newTicket(custA, "결제 오류");
  tk.t2 = await newTicket(custB, "로그인 실패");
  tk.t3 = await newTicket(custA, "느린 화면");
  tk.t4 = await newTicket(custB, "메일 미수신");
  tk.t5 = await newTicket(custA, "지난달 문의");
  await shape(tk.t1, {
    created: "2026-11-02 10:00",
    responded: "2026-11-02 11:00",
    resolved: "2026-11-02 14:00",
    teamId: teamX.id,
    deadlines: { response: { due: "2026-11-02 12:00", met: "2026-11-02 11:00" }, resolution: { due: "2026-11-02 18:00", met: "2026-11-02 14:00" } },
  });
  await shape(tk.t2, {
    created: "2026-11-03 10:00",
    responded: "2026-11-03 13:00",
    resolved: "2026-11-04 10:00",
    reopen: 1,
    teamId: teamY.id,
    deadlines: { response: { due: "2026-11-03 12:00", met: "2026-11-03 13:00", breached: "2026-11-03 12:00" }, resolution: { due: "2026-11-04 12:00", met: "2026-11-04 10:00" } },
  });
  await shape(tk.t3, { created: "2026-11-05 10:00", responded: "2026-11-05 10:30", teamId: teamX.id, deadlines: { response: { due: "2026-11-05 12:00", met: "2026-11-05 10:30" } } });
  await shape(tk.t4, { created: "2026-11-06 10:00" });
  await shape(tk.t5, {
    created: "2026-10-15 10:00",
    responded: "2026-10-15 11:00",
    resolved: "2026-10-16 10:00",
    deadlines: { response: { due: "2026-10-15 12:00", met: "2026-10-15 11:00" }, resolution: { due: "2026-10-16 18:00", met: "2026-10-16 10:00" } },
  });
});
afterAll(t.close);

describe("AC-29 서비스 리포트", () => {
  const NOV = "from=2026-11-01&to=2026-11-30";

  it("기간 안의 접수·해결·응답 시간·재오픈율을 직접 센 값과 같게 낸다", async () => {
    const r = await getReport(admin, NOV);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      timezone: "Asia/Seoul",
      period: { from: "2026-11-01", to: "2026-11-30", days: 30 },
      totals: { created: 4, resolved: 2, reopened: 1, reopenRate: 0.5 },
      // 첫 응답 [30, 60, 180]분, 해결 [240, 1440]분.
      firstResponse: { count: 3, medianMinutes: 60, averageMinutes: 90, p90Minutes: 156 },
      resolution: { count: 2, medianMinutes: 840, averageMinutes: 840, p90Minutes: 1320, averageWaitingMinutes: 0 },
      devLeadTime: { count: 0, medianMinutes: null },
    });
    expect(r.body.trend.bucket).toBe("day");
    expect(r.body.trend.items).toHaveLength(30);
    expect(r.body.trend.items.find((i: { start: string }) => i.start === "2026-11-02")).toEqual({ start: "2026-11-02", created: 1, resolved: 1 });
    expect(r.body.trend.items.find((i: { start: string }) => i.start === "2026-11-04")).toEqual({ start: "2026-11-04", created: 0, resolved: 1 });
  });

  it("SLA 준수율은 기간 안에 판정이 난 기한으로 계산하고, 판정이 없으면 null 이다", async () => {
    const r = await getReport(admin, NOV);
    expect(r.body.sla).toEqual({ response: { decided: 3, met: 2, rate: 0.6667 }, resolution: { decided: 2, met: 2, rate: 1 } });
    const empty = await getReport(admin, "from=2026-09-01&to=2026-09-30");
    expect(empty.body.sla.response).toEqual({ decided: 0, met: 0, rate: null });
    expect(empty.body.totals.reopenRate).toBeNull();
    expect(empty.body.firstResponse.medianMinutes).toBeNull();
  });

  it("묶음의 접수 합은 전체와 같고, 고객사 A만 맡은 담당자는 A로 거른 숫자를 본다", async () => {
    const r = await getReport(admin, `${NOV}&groupBy=team`);
    const groups = r.body.groups as { key: string | null; name: string | null; created: number; resolved: number; slaDecided: number; slaMet: number }[];
    expect(groups.reduce((sum, g) => sum + g.created, 0)).toBe(4);
    expect(groups.find((g) => g.key === teamX.publicId)).toMatchObject({ name: "지원팀", created: 2, resolved: 1, slaDecided: 3, slaMet: 3 });
    expect(groups.find((g) => g.key === teamY.publicId)).toMatchObject({ name: "개발지원팀", created: 1, resolved: 1, slaDecided: 2, slaMet: 1 });
    expect(groups.find((g) => g.key === null)).toMatchObject({ name: null, created: 1, resolved: 0 });

    const filtered = await getReport(admin, `${NOV}&customer=${customerA}`);
    const scoped = await getReport(agentA, NOV);
    expect(scoped.body.totals).toEqual(filtered.body.totals);
    expect(scoped.body.totals).toMatchObject({ created: 2, resolved: 1 });
    expect(scoped.body.sla).toEqual(filtered.body.sla);

    const byType = await getReport(admin, `${NOV}&groupBy=type`);
    expect(byType.body.groups).toEqual([expect.objectContaining({ key: "bug", name: null, created: 4 })]);
  });

  it("기간·형식이 틀리거나 권한이 없으면 거절한다", async () => {
    expect((await getReport(admin, "from=2026-01-01&to=2027-01-02")).body.error.fields).toEqual([{ field: "to", code: "NOT_ALLOWED" }]);
    expect((await getReport(admin, "from=2026-11-30&to=2026-11-01")).body.error.fields).toEqual([{ field: "to", code: "NOT_ALLOWED" }]);
    expect((await getReport(admin, "from=2026-13-01")).body.error.fields).toEqual([{ field: "from", code: "INVALID_FORMAT" }]);
    expect((await getReport(admin, `${NOV}&groupBy=mood`)).body.error.fields).toEqual([{ field: "groupBy", code: "NOT_ALLOWED" }]);
    expect((await getReport(custA, NOV)).status).toBe(403);
    const viaToken = await client({ token }).call(report, "GET", `/api/v1/reports/service?${NOV}`);
    expect(viaToken.body.error.code).toBe("TOKEN_NOT_ALLOWED");
  });

  it("CSV 는 머리글과 묶음 수만큼의 줄을 화면 값 그대로 담는다", async () => {
    const response = await exportReport(
      new Request(`${APP_URL}/api/v1/reports/service/export?${NOV}&groupBy=team`, {
        headers: { cookie: [...admin.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-forwarded-for": "198.51.100.130" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    // 엑셀이 UTF-8 로 읽도록 BOM 이 붙는다(text() 는 BOM 을 지우므로 바이트로 본다).
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).trim().split("\r\n");
    expect(lines[0]).toBe("팀,접수,해결,첫 응답 중앙값(분),해결 중앙값(분),SLA 판정,SLA 충족,SLA 준수율(%)");
    expect(lines).toHaveLength(4);
    expect(lines).toContain("지원팀,2,1,45,240,3,3,100");
    expect(lines).toContain("없음,1,0,,,0,0,");
  });
});

describe("AC-30 답변 템플릿", () => {
  let shared = { id: "", version: 0 };
  let personal = "";
  const BODY = "{{요청자}}님, {{티켓번호}} {{제목}} 건입니다. {{주문번호}} - {{담당자}}";
  const create = (c: C, body: object) => c.call(createTemplateRoute, "POST", "/x", { body });
  const list = (c: C, q = "") => c.call(listTemplatesRoute, "GET", `/api/v1/reply-templates${q}`);
  const render = (c: C, ticketId: string, id: string) => c.call(renderRoute, "POST", "/x", { params: { ticketId, id } });

  it("공용은 모두 보고 개인은 주인만 본다", async () => {
    const made = await create(admin, { scope: "shared", name: "접수 안내", body: BODY });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ scope: "shared", name: "접수 안내", version: 1, can: ["edit", "archive"] });
    shared = { id: made.body.id, version: made.body.version };
    const mine = await create(agent, { scope: "personal", name: "내 문구", body: "확인 중입니다." });
    expect(mine.status).toBe(201);
    personal = mine.body.id;

    const seen = await list(agentA);
    expect(seen.body.items.map((i: { name: string }) => i.name)).toEqual(["접수 안내"]);
    expect(seen.body.items[0].can).toEqual([]);
    expect((await list(agent)).body.items.map((i: { name: string }) => i.name)).toEqual(["접수 안내", "내 문구"]);
    expect((await agentA.call(patchTemplate, "PATCH", "/x", { params: { id: personal }, body: { expectedVersion: 1, name: "x" } })).status).toBe(404);
    expect((await list(custA)).status).toBe(403);
  });

  it("담당자는 공용을 만들거나 고칠 수 없고, 이름 중복과 옛 버전은 거절한다", async () => {
    expect((await create(agent, { scope: "shared", name: "남의 공용", body: "x" })).body.error.code).toBe("ACTION_NOT_ALLOWED");
    expect((await agent.call(patchTemplate, "PATCH", "/x", { params: { id: shared.id }, body: { expectedVersion: shared.version, body: "x" } })).body.error.code).toBe(
      "ACTION_NOT_ALLOWED",
    );
    expect((await create(admin, { scope: "shared", name: "접수 안내 ", body: "x" })).body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
    // 개인 템플릿은 사람마다 따로라 같은 이름을 써도 된다.
    expect((await create(agentA, { scope: "personal", name: "내 문구", body: "x" })).status).toBe(201);
    const ok = await admin.call(patchTemplate, "PATCH", "/x", { params: { id: shared.id }, body: { expectedVersion: shared.version, body: BODY } });
    expect(ok.body.version).toBe(2);
    expect((await admin.call(patchTemplate, "PATCH", "/x", { params: { id: shared.id }, body: { expectedVersion: 1, body: BODY } })).status).toBe(409);
    shared.version = 2;
  });

  it("티켓 값으로 채우고 채우지 못한 항목을 알려 준다", async () => {
    const filled = await render(agent, tk.t1.publicId, shared.id);
    expect(filled.status).toBe(200);
    expect(filled.body).toEqual({ body: `박고객님, TKT-${tk.t1.number} 결제 오류 건입니다. {{주문번호}} - 김담당`, unresolved: ["주문번호"] });

    // 계정 없는 요청자(메일 접수)는 요청자 이름을 채울 수 없다.
    await t.db.update(tickets).set({ channel: "email", requesterContact: "email", requesterUserId: null, replyEmail: "guest@m13.test" }).where(eq(tickets.id, tk.t4.id));
    expect((await render(agent, tk.t4.publicId, shared.id)).body.unresolved).toEqual(["요청자", "주문번호"]);
    // 볼 수 없는 티켓(고객사 B)과 다른 사람의 개인 템플릿은 없는 것으로 본다.
    expect((await render(agentA, tk.t2.publicId, shared.id)).status).toBe(404);
    expect((await render(agentA, tk.t1.publicId, personal)).status).toBe(404);
  });

  it("보관하면 목록과 채우기에서 빠지고 되살리면 돌아온다. 공용 변경은 변경 이력에 남는다", async () => {
    const archived = await admin.call(archiveTemplateRoute, "POST", "/x", { params: { id: shared.id } });
    expect(archived.body.archivedAt).not.toBeNull();
    expect((await list(agent)).body.items.map((i: { name: string }) => i.name)).toEqual(["내 문구"]);
    expect((await list(admin, "?archived=true")).body.items.map((i: { name: string }) => i.name)).toContain("접수 안내");
    expect((await render(agent, tk.t1.publicId, shared.id)).status).toBe(404);
    expect((await admin.call(restoreTemplateRoute, "POST", "/x", { params: { id: shared.id } })).body.archivedAt).toBeNull();
    expect((await list(agent)).body.items.map((i: { name: string }) => i.name)).toEqual(["접수 안내", "내 문구"]);

    const logs = await t.db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.targetType, "reply_template"));
    expect(logs.map((l) => l.action).sort()).toEqual(["reply_template.archived", "reply_template.created", "reply_template.restored", "reply_template.updated"]);
  });
});

describe("AC-31 외부 알림 채널", () => {
  let slack = "";
  const create = (body: object) => admin.call(createChannelRoute, "POST", "/x", { body });
  const deliveriesOf = (publicId: string) =>
    t.db
      .select({ delivery: channelDeliveries })
      .from(channelDeliveries)
      .innerJoin(notificationChannels, eq(notificationChannels.id, channelDeliveries.channelId))
      .where(eq(notificationChannels.publicId, publicId))
      .then((rows) => rows.map((r) => r.delivery));
  /** 큐 대신 쌓인 발송을 바로 처리한다. */
  const flush = async (publicId: string) => {
    for (const d of await deliveriesOf(publicId)) if (d.status === "queued") await deliverChannel(t.app, d.publicId);
  };
  const dispatch = (notice: Parameters<typeof dispatchChannels>[2]) => t.db.transaction((tx) => dispatchChannels(t.app, tx, notice));

  it("등록은 관리자의 재인증이 필요하고, 안전하지 않은 주소는 거절한다", async () => {
    const body = { name: "지원팀 알림", format: "slack", url: "https://hooks.example.test/T000/B000/xyz", events: ["sla_breached", "ticket_created"] };
    // 로그인 직후는 재인증으로 친다. 오래전에 확인한 세션으로 만든다.
    await t.db.update(userSessions).set({ reauthAt: null }).where(eq(userSessions.userId, u.admin.id));
    expect((await create(body)).body.error.code).toBe("REAUTH_REQUIRED");
    expect((await admin.call(reauth, "POST", "/x", { body: { currentPassword: PASSWORD } })).status).toBe(204);
    expect((await agent.call(createChannelRoute, "POST", "/x", { body })).status).toBe(403);
    for (const url of ["http://hooks.example.test/x", "https://10.0.0.5/x", "https://internal.test/x", "https://localhost/x"]) {
      expect((await create({ ...body, url })).body.error.fields, url).toEqual([{ field: "url", code: "NOT_ALLOWED" }]);
    }
    expect((await create({ ...body, url: "not a url" })).body.error.fields).toEqual([{ field: "url", code: "INVALID_FORMAT" }]);
    expect((await create({ ...body, events: ["ticket_assigned"] })).status).toBe(422);

    const made = await create(body);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ format: "slack", urlHost: "hooks.example.test", isActive: true, consecutiveFailures: 0 });
    expect(JSON.stringify(made.body)).not.toContain("xyz");
    expect(made.body.secret).toBeUndefined();
    slack = made.body.id;
    expect((await create(body)).body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
  });

  it("고른 종류의 사건만 한 번씩 채널로 보내고, 고객 연락처는 보내지 않는다", async () => {
    t.channel.sent.length = 0;
    const ticket = await newTicket(custA, "주문 내역 오류");
    await flush(slack);
    expect(t.channel.sent).toHaveLength(1);
    const first = JSON.parse(t.channel.sent[0].body);
    expect(first.text).toBe(`[새 요청 접수] TKT-${ticket.number} 주문 내역 오류\n${APP_URL}/ops/tickets/${ticket.publicId}`);
    expect(t.channel.sent[0].body).not.toContain("custa@m13.test");
    expect(t.channel.sent[0].body).not.toContain("고객 A");

    // 배정은 개인 알림이라 채널로 가지 않는다.
    const [row] = await t.db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect((await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.publicId }, body: { expectedVersion: row.version, assigneeId: u.agent.publicId } })).status).toBe(200);
    // 첫 응답 기한을 넘기면 초과 한 번(이 채널은 임박을 고르지 않았다).
    await t.db.update(ticketDeadlines).set({ dueAt: new Date(Date.now() - 60_000), warnAt: new Date(Date.now() - 120_000) }).where(and(eq(ticketDeadlines.ticketId, ticket.id), eq(ticketDeadlines.kind, "response")));
    expect((await sweepSla(t.app)).sent).toBeGreaterThanOrEqual(1);
    await sweepSla(t.app);
    await flush(slack);
    expect(t.channel.sent).toHaveLength(2);
    expect(JSON.parse(t.channel.sent[1].body).text).toContain(`[첫 응답 기한 초과] TKT-${ticket.number}`);
    expect((await deliveriesOf(slack)).every((d) => d.status === "sent")).toBe(true);
  });

  it("json 형식은 비밀값을 한 번만 주고, 서명과 머리글을 붙여 보낸다", async () => {
    const made = await create({ name: "운영 연동", format: "json", url: "https://ops.example.test/hook", events: ["approval_requested"] });
    expect(made.status).toBe(201);
    const secret = made.body.secret as string;
    expect(secret.length).toBeGreaterThan(30);
    const listed = await admin.call(listChannelsRoute, "GET", "/x");
    expect(JSON.stringify(listed.body)).not.toContain(secret);
    expect(JSON.stringify(listed.body)).not.toContain("/hook");

    t.channel.sent.length = 0;
    expect((await admin.call(testChannelRoute, "POST", "/x", { params: { id: made.body.id } })).status).toBe(202);
    await flush(made.body.id);
    const [sent] = t.channel.sent;
    expect(sent.url).toBe("https://ops.example.test/hook");
    expect(sent.headers["X-Unknot-Event"]).toBe("test");
    const [, at, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(sent.headers["X-Unknot-Signature"])!;
    expect(v1).toBe(signChannelBody(secret, Number(at), sent.body));
    expect(v1).toBe(createHmac("sha256", secret).update(`${at}.${sent.body}`).digest("hex"));
    expect(JSON.parse(sent.body)).toMatchObject({ id: sent.headers["X-Unknot-Delivery"], event: "test", ticket: null });
    const history = await admin.call(channelDeliveriesRoute, "GET", "/x", { params: { id: made.body.id } });
    expect(history.body.items).toEqual([expect.objectContaining({ kind: "test", status: "sent", attempts: 1 })]);
  });

  it("팀·프로젝트로 거른 채널은 맞는 사건만 받고, 팀 채널은 저장소 배포를 받지 않는다", async () => {
    const team = await create({ name: "지원팀 전용", format: "slack", url: "https://hooks.example.test/team", events: ["ticket_created", "repository_deployment"], teamId: teamX.publicId });
    const project = await create({ name: "P 배포", format: "slack", url: "https://hooks.example.test/p", events: ["repository_deployment"], projectId: projectP.publicId });
    expect(team.status).toBe(201);
    expect(project.status).toBe(201);
    const ref = { ...tk.t1 };
    await dispatch({ kind: "ticket_created", organizationId: orgId, ticket: ref, detail: {} }); // 지원팀 티켓
    await dispatch({ kind: "ticket_created", organizationId: orgId, ticket: { ...tk.t2 }, detail: {} }); // 개발지원팀
    const deploy = { kind: "repository_deployment" as const, organizationId: orgId, detail: { label: "BE", fullName: "acme/api", environment: "production", version: "v1.2.0", result: "success", kind: "deployment" } };
    await dispatch({ ...deploy, projectIds: [projectP.id], dedupeKey: "repository_deployment:d1" });
    await dispatch({ ...deploy, projectIds: [projectP.id], dedupeKey: "repository_deployment:d1" }); // 같은 기록은 한 번
    await dispatch({ ...deploy, projectIds: [999_999], dedupeKey: "repository_deployment:d2" }); // 다른 프로젝트

    expect((await deliveriesOf(team.body.id)).map((d) => d.ticketId)).toEqual([tk.t1.id]);
    const projectRows = await deliveriesOf(project.body.id);
    expect(projectRows).toHaveLength(1);
    expect((projectRows[0].payload as { text: string }).text).toBe("[운영 배포 성공] BE(acme/api) · v1.2.0 · production");
  });

  it("끝내 실패하면 failed 로 두고, 10번 이어지면 채널을 끄고 운영 점검에 보여 준다", async () => {
    const made = await create({ name: "끊긴 채널", format: "slack", url: "https://down.example.test/x", events: ["reopen_requested"] });
    const id = made.body.id as string;
    t.channel.state.reply = { ok: false, retryable: true, error: "받는 쪽이 500로 응답했습니다." };
    await dispatch({ kind: "reopen_requested", organizationId: orgId, ticket: { ...tk.t3 }, detail: {} });
    const [first] = await deliveriesOf(id);
    // 다시 시도할 수 있는 오류는 던져서 큐에 맡긴다.
    await expect(deliverChannel(t.app, first.publicId, 0)).rejects.toThrow();
    expect((await deliveriesOf(id))[0]).toMatchObject({ status: "queued", attempts: 1 });
    expect(await deliverChannel(t.app, first.publicId, 5)).toBe("failed");

    t.channel.state.reply = { ok: false, retryable: false, error: "받는 쪽이 404로 응답했습니다." };
    for (let i = 0; i < 9; i++) {
      await dispatch({ kind: "reopen_requested", organizationId: orgId, ticket: { ...tk.t3 }, detail: {} });
      await flush(id);
    }
    const [channel] = await t.db.select().from(notificationChannels).where(eq(notificationChannels.publicId, id));
    expect(channel).toMatchObject({ isActive: false, consecutiveFailures: 10, lastError: "받는 쪽이 404로 응답했습니다." });
    expect(channel.autoDisabledAt).not.toBeNull();
    expect((await t.db.select().from(auditLogs).where(and(eq(auditLogs.targetId, id), eq(auditLogs.action, "notification_channel.auto_disabled")))).length).toBe(1);
    const overview = await admin.call(operations, "GET", "/x");
    expect(overview.body.channels.failed24h).toBeGreaterThanOrEqual(10);
    expect(overview.body.channels.disabled).toEqual([expect.objectContaining({ id, name: "끊긴 채널" })]);
    // 꺼진 채널로는 더 보내지 않는다.
    expect(await dispatch({ kind: "reopen_requested", organizationId: orgId, ticket: { ...tk.t3 }, detail: {} })).toBe(0);

    t.channel.state.reply = { ok: true, status: 200 };
    const on = await admin.call(patchChannel, "PATCH", "/x", { params: { id }, body: { expectedVersion: channel.version, isActive: true } });
    expect(on.body).toMatchObject({ isActive: true, consecutiveFailures: 0, autoDisabledAt: null });
    expect((await admin.call(operations, "GET", "/x")).body.channels.disabled).toEqual([]);
  });

  it("주소를 바꿀 때만 재인증을 보고, 보관하면 꺼진다. 30일 지난 기록은 정리 작업이 지운다", async () => {
    const [row] = await t.db.select().from(notificationChannels).where(eq(notificationChannels.publicId, slack));
    await t.db.update(userSessions).set({ reauthAt: null }).where(eq(userSessions.userId, u.admin.id)); // 재인증 유효 시간이 지났다.
    expect((await admin.call(patchChannel, "PATCH", "/x", { params: { id: slack }, body: { expectedVersion: row.version, url: "https://hooks.example.test/new" } })).body.error.code).toBe(
      "REAUTH_REQUIRED",
    );
    const renamed = await admin.call(patchChannel, "PATCH", "/x", { params: { id: slack }, body: { expectedVersion: row.version, name: "지원팀 채널" } });
    expect(renamed.body.name).toBe("지원팀 채널");
    const archived = await admin.call(archiveChannelRoute, "POST", "/x", { params: { id: slack } });
    expect(archived.body).toMatchObject({ isActive: false });
    expect((await admin.call(listChannelsRoute, "GET", "/x")).body.items.map((i: { id: string }) => i.id)).not.toContain(slack);

    const before = (await deliveriesOf(slack)).length;
    expect(before).toBeGreaterThan(0);
    await t.db.update(channelDeliveries).set({ createdAt: new Date(t.app.now().getTime() - 31 * 86_400_000) }).where(eq(channelDeliveries.channelId, row.id));
    await cleanupChannelDeliveries(t.db, t.app.now());
    expect(await deliveriesOf(slack)).toHaveLength(0);
  });
});
