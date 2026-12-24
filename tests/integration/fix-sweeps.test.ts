import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as putResolutionPolicies } from "@/app/api/v1/admin/config/resolution-policies/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { customers, tickets, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { sweepResolved, sweepWaiting } from "@/server/services/ticket-ops";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

/**
 * 주기 정리가 대상을 놓치지 않는지(감사 2·9번).
 * 예전에는 앞에서 200건(또는 500건)만 읽은 뒤 조건을 봐서, 조건에 안 맞는 티켓이 그만큼 쌓이면 뒤의 대상이 영영 처리되지 않았다.
 */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const DAY = 86_400_000;
const admin = client({ ip: "198.51.100.81" });
const agent = client({ ip: "198.51.100.82" });
const custA = client({ ip: "198.51.100.83" });
const custB = client({ ip: "198.51.100.84" });
const u: Record<string, typeof users.$inferSelect> = {};
let customerB = "";
let n = 0;
const key = () => `sweep-key-${++n}-${Date.now()}`;

type C = ReturnType<typeof client>;
const version = async (id: string) => (await admin.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.version as number;
const move = async (id: string, action: string, message?: string) =>
  agent.call(transition, "POST", "/x", { params: { ticketId: id }, body: { action, expectedVersion: await version(id), ...(message ? { message } : {}) } });
async function working(c: C, title: string) {
  const created = await c.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title, body: "확인해 주세요" }, headers: { "idempotency-key": key() } });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  expect((await admin.call(patchTicket, "PATCH", "/x", { params: { ticketId: id }, body: { expectedVersion: await version(id), assigneeId: u.agent.publicId } })).status).toBe(200);
  expect((await move(id, "start")).status).toBe(200);
  return id;
}
const row = async (id: string) => (await t.db.select().from(tickets).where(eq(tickets.publicId, id)))[0];

/** 티켓 한 건을 count 번 복사한다. 번호만 새로 매긴다(조건에 안 맞는 티켓을 많이 쌓기 위한 것). */
async function clone(publicId: string, count: number, firstNumber: number) {
  const { rows } = await t.db.execute<{ cols: string }>(sql`
    select string_agg(format('%I', column_name), ', ') as cols from information_schema.columns
    where table_schema = 'public' and table_name = 'tickets' and column_name not in ('id', 'public_id', 'number', 'reply_token_hash')`);
  const cols = rows[0].cols;
  await t.db.execute(sql.raw(`insert into tickets (${cols}, number) select ${cols}, ${firstNumber} + g from tickets, generate_series(1, ${count}) g where public_id = '${publicId}'`));
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "정리 시험 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerB = b.publicId;
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@sweep.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("custA", "customer", { customerId: a.id });
  await make("custB", "customer", { customerId: b.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [custA, "custA"], [custB, "custB"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@sweep.test`, password: PASSWORD } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("해결 뒤 무응답 종료", () => {
  it("정책이 꺼진 고객사의 해결 티켓이 수백 건 앞에 쌓여 있어도, 기간이 지난 티켓을 종료한다", async () => {
    const set = await admin.call(putResolutionPolicies, "PUT", "/x", {
      body: { items: [{ customerId: null, enabled: true, days: 3 }, { customerId: customerB, enabled: false, days: 3 }] },
    });
    expect(set.status).toBe(200);
    // 고객 B(정책 꺼짐)의 해결 티켓 251건이 먼저 있다.
    const optedOut = await working(custB, "B는 자동 종료하지 않음");
    expect((await move(optedOut, "resolve", "해결했습니다")).status).toBe(200);
    await clone(optedOut, 250, 10_000);
    // 그 뒤에 고객 A의 해결 티켓이 하나 있다.
    const silent = await working(custA, "무응답");
    expect((await move(silent, "resolve", "해결했습니다")).status).toBe(200);
    const recent = await working(custA, "아직 기간 안");
    expect((await move(recent, "resolve", "해결했습니다")).status).toBe(200);
    await t.db.update(tickets).set({ resolvedAt: new Date(t.app.now().getTime() + 2 * DAY) }).where(eq(tickets.publicId, recent));

    t.advance(3 * DAY + 60_000);
    const swept = await sweepResolved(t.app);
    t.advance(-(3 * DAY + 60_000));

    expect(swept).toEqual({ closed: 1 });
    expect(await row(silent)).toMatchObject({ status: "closed", closeReason: "no_response" });
    expect((await row(recent)).status).toBe("resolved");
    const left = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from tickets where status = 'resolved'`);
    expect(left.rows[0].n).toBe(252);
  });
});

describe("답변 대기 무응답 처리", () => {
  it("기한이 안 된 대기 티켓이 수백 건 앞에 쌓여 있어도, 기한이 된 티켓을 알리고 종료한다", async () => {
    const fresh = await working(custA, "방금 물어본 건");
    expect((await move(fresh, "wait", "로그를 보내 주세요.")).status).toBe(200);
    await clone(fresh, 520, 20_000);
    const remind = await working(custA, "7일째 답이 없는 건");
    expect((await move(remind, "wait", "확인 부탁드립니다.")).status).toBe(200);
    const close = await working(custA, "14일째 답이 없는 건");
    expect((await move(close, "wait", "확인 부탁드립니다.")).status).toBe(200);
    const now = t.app.now().getTime();
    await t.db.update(tickets).set({ waitingSince: new Date(now - 7 * DAY - 60_000) }).where(eq(tickets.publicId, remind));
    await t.db.update(tickets).set({ waitingSince: new Date(now - 14 * DAY - 60_000), reminderSentAt: new Date(now - 7 * DAY) }).where(eq(tickets.publicId, close));

    expect(await sweepWaiting(t.app)).toEqual({ reminded: 1, closed: 1 });
    expect(await row(close)).toMatchObject({ status: "closed", closeReason: "no_response" });
    expect((await row(remind)).reminderSentAt).not.toBeNull();
    expect(await row(fresh)).toMatchObject({ status: "waiting_for_requester", reminderSentAt: null });
    // 다시 돌려도 같은 티켓을 또 알리거나 닫지 않는다.
    expect(await sweepWaiting(t.app)).toEqual({ reminded: 0, closed: 0 });
  });
});
