import { createHmac } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as createInvitation } from "@/app/api/v1/admin/invitations/route";
import { POST as resendInvitation } from "@/app/api/v1/admin/invitations/[id]/resend/route";
import { POST as revokeInvitation } from "@/app/api/v1/admin/invitations/[id]/revoke/route";
import { POST as reprocess } from "@/app/api/v1/admin/email-deliveries/[deliveryId]/reprocess/route";
import { POST as createMailbox } from "@/app/api/v1/admin/mailboxes/route";
import { PATCH as patchUser } from "@/app/api/v1/admin/users/[userId]/route";
import { POST as createPersonalToken } from "@/app/api/v1/auth/api-tokens/route";
import { POST as lookupInvitation } from "@/app/api/v1/auth/invitations/lookup/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as changePassword } from "@/app/api/v1/auth/password/route";
import { POST as resetConfirm } from "@/app/api/v1/auth/password-reset/confirm/route";
import { POST as resetRequest } from "@/app/api/v1/auth/password-reset/request/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { GET as session } from "@/app/api/v1/auth/session/route";
import { GET as getTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as emailWebhook } from "@/app/api/v1/webhooks/email/[mailboxId]/route";
import { POST as githubWebhook } from "@/app/api/v1/webhooks/github/route";
import type { App } from "@/server/app";
import { resolveSession } from "@/server/auth/actor";
import {
  auditLogs,
  customers,
  inboundMails,
  loginThrottles,
  passwordResets,
  ticketMessages,
  ticketParticipants,
  tickets,
  userSessions,
  type users,
} from "@/server/db/schema";
import { readEnv } from "@/server/env";
import { describeError } from "@/server/http/errors";
import { JSON_BODY_LIMIT, json, readBody, route } from "@/server/http/route";
import { createBotCheck } from "@/server/integrations/bot-check";
import { derivedToken, sourceOf } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { authOf, processInbound } from "@/server/services/inbound-mail";
import { replyTokenOf } from "@/server/services/reply-token";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET, TEST_URL } from "../helpers/db";

/** 보안 점검(2026-12-24)에서 고친 것. 번호는 점검 보고의 발견 번호다. */

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const NEW_PASSWORD = "fresh cucumber combo 4!";
type C = ReturnType<typeof client>;
const admin = client({ ip: "198.51.100.201" });
const agent = client({ ip: "198.51.100.202" });
const u: Record<string, typeof users.$inferSelect> = {};
const ids = { customerA: "", customerB: "" };
let customerA = 0;
const mailboxes = { open: { id: "", secret: "" }, closed: { id: "", secret: "" } };
let n = 0;

const signIn = (c: C, email: string, password = PASSWORD) => c.call(login, "POST", "/api/v1/auth/login", { body: { email, password } });
const confirmPassword = (c: C, password = PASSWORD) => c.call(reauth, "POST", "/api/v1/auth/reauth", { body: { currentPassword: password } });
const invite = (c: C, body: object) => c.call(createInvitation, "POST", "/api/v1/admin/invitations", { body });
const key = () => `k-${++n}-${Date.now()}`;
const newTicket = (c: C, title: string) =>
  c.call(createTicket, "POST", "/api/v1/tickets", { body: { type: "incident", title, body: "본문입니다." }, headers: { "idempotency-key": key() } });
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });

type Mail = { from: string; to?: string[]; auth?: object | null; text?: string };
async function receive(box: { id: string; secret: string }, mail: Mail) {
  const payload = {
    messageId: `<s${++n}-${Date.now()}@mail.test>`,
    from: { email: mail.from, name: "보낸 사람" },
    to: mail.to ?? ["help@sec.test"],
    subject: "문의드립니다",
    text: mail.text ?? "내용입니다.",
    headers: { autoSubmitted: "no" },
    ...(mail.auth === null ? {} : { auth: mail.auth ?? { spf: "pass", dkim: "pass", dmarc: "pass" } }),
  };
  const raw = JSON.stringify(payload);
  const response = await emailWebhook(
    new Request(`${APP_URL}/api/v1/webhooks/email/${box.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-unknot-signature": `sha256=${createHmac("sha256", box.secret).update(raw).digest("hex")}` },
      body: raw,
    }),
    { params: Promise.resolve({ mailboxId: box.id }) },
  );
  expect(response.status).toBe(202);
  const { id } = (await response.json()) as { id: string };
  await processInbound(t.app, id);
  const [row] = await t.db.select().from(inboundMails).where(eq(inboundMails.publicId, id));
  return row;
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "보안 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerA = a.id;
  Object.assign(ids, { customerA: a.publicId, customerB: b.publicId });
  const make = async (k: string, role: "admin" | "agent" | "member" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@sec.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("member", "member");
  await make("custa", "customer", { customerId: a.id });
  await make("mover", "customer", { customerId: a.id });
  await make("writer", "customer", { customerId: a.id });
  expect((await signIn(admin, "admin@sec.test")).status).toBe(200);
  expect((await signIn(agent, "agent@sec.test")).status).toBe(200);
  // 메일함 만들기는 다시 인증이 필요한 동작이다. 로그인 직후라 통과한다.
  for (const [name, acceptGuests] of [["open", true], ["closed", false]] as const) {
    const created = await admin.call(createMailbox, "POST", "/x", { body: { address: `${name}@sec.test`, acceptGuests } });
    expect(created.status).toBe(201);
    mailboxes[name] = { id: created.body.id, secret: created.body.secret };
  }
});
afterAll(t.close);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("5. 발신지는 호출자가 꾸밀 수 없는 값만 쓴다", () => {
  it("none 은 전달 머리글을 읽지 않고, cloudflare 는 CF-Connecting-IP 만 읽는다", () => {
    const forged = new Headers({ "x-forwarded-for": "203.0.113.5, 198.51.100.9", "cf-connecting-ip": "203.0.113.77", "x-real-ip": "203.0.113.6" });
    expect(sourceOf(forged, "none")).toBe("unknown");
    expect(sourceOf(forged, "cloudflare")).toBe("203.0.113.77");
    // 터널을 거치지 않아 머리글이 없으면 X-Forwarded-For 로 내려가지 않는다.
    expect(sourceOf(new Headers({ "x-forwarded-for": "203.0.113.5" }), "cloudflare")).toBe("unknown");
    expect(sourceOf(new Headers({ "cf-connecting-ip": "not-an-ip" }), "cloudflare")).toBe("unknown");
    expect(sourceOf(new Headers({ "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" }), "cloudflare")).toBe("2001:db8:1:2::/64");
  });

  it("X-Forwarded-For 를 바꿔 가며 보내도 같은 발신지로 세어 한도에 걸린다", async () => {
    const caller = client({ ip: "198.51.100.210" });
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      const res = await caller.call(lookupInvitation, "POST", "/api/v1/auth/invitations/lookup", {
        body: { token: "no-such-token" },
        headers: { "x-forwarded-for": `203.0.113.${i + 1}` },
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30).every((status) => status === 422)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("세션 행에 적는 발신지도 판정한 값이다", async () => {
    const caller = client({ ip: "198.51.100.211" });
    const res = await caller.call(login, "POST", "/api/v1/auth/login", {
      body: { email: "writer@sec.test", password: PASSWORD },
      headers: { "x-forwarded-for": "203.0.113.250" },
    });
    expect(res.status).toBe(200);
    const [row] = await t.db.select().from(userSessions).where(eq(userSessions.userId, u.writer.id)).orderBy(desc(userSessions.id)).limit(1);
    expect(row.ipAddress).toBe("198.51.100.211");
  });
});

describe("6. 요청 본문은 한도까지만 읽는다", () => {
  const streamOf = (chunks: number, size: number, onPull?: () => void) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        onPull?.();
        if (chunks-- > 0) controller.enqueue(new Uint8Array(size));
        else controller.close();
      },
    });
  const post = (url: string, init: { headers?: Record<string, string>; body: BodyInit }) =>
    new Request(url, { method: "POST", ...init, duplex: "half" } as RequestInit);

  it("길이를 알린 본문은 읽지 않고 거절하고, 알리지 않은 본문은 세다가 끊는다", async () => {
    let pulled = 0;
    const declared = post(`${APP_URL}/x`, { headers: { "content-length": "5000" }, body: streamOf(10, 500, () => (pulled += 1)) });
    await expect(readBody(declared, 1000)).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", status: 413 });
    expect(pulled).toBeLessThanOrEqual(1);

    pulled = 0;
    const streamed = post(`${APP_URL}/x`, { body: streamOf(100, 500, () => (pulled += 1)) });
    await expect(readBody(streamed, 1000)).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(pulled).toBeLessThan(10);

    const small = await readBody(post(`${APP_URL}/x`, { body: streamOf(3, 100) }), 1000);
    expect(small.byteLength).toBe(300);
  });

  it("JSON 경로는 1MiB 를 넘는 본문을 413 으로 거절한다", async () => {
    const caller = client({ ip: "198.51.100.212" });
    const res = await caller.call(login, "POST", "/api/v1/auth/login", { body: { email: "x@sec.test", password: "p".repeat(JSON_BODY_LIMIT + 10) } });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("웹훅은 서명 머리글이 없으면 본문을 읽지 않고, 있으면 한도까지만 읽는다", async () => {
    let pulled = 0;
    const url = `${APP_URL}/api/v1/webhooks/email/${mailboxes.open.id}`;
    const segment = { params: Promise.resolve({ mailboxId: mailboxes.open.id }) };
    const unsigned = await emailWebhook(post(url, { body: streamOf(1000, 65536, () => (pulled += 1)) }), segment);
    expect(unsigned.status).toBe(401);
    expect(pulled).toBeLessThanOrEqual(1);

    const big = await emailWebhook(post(url, { headers: { "x-unknot-signature": "sha256=00", "content-length": String(5 * 1024 * 1024) }, body: "{}" }), segment);
    expect(big.status).toBe(413);
    const github = await githubWebhook(
      post(`${APP_URL}/api/v1/webhooks/github`, { headers: { "x-hub-signature-256": "sha256=00", "content-length": String(26 * 1024 * 1024) }, body: "{}" }),
    );
    expect(github.status).toBe(413);
  });
});

describe("11. 오류 로그에 질의 매개변수를 남기지 않는다", () => {
  it("실패한 질의는 질의문과 DB 오류 코드만 남기고 입력값은 남기지 않는다", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = route({ access: { kind: "public" }, app: () => t.app }, async () => {
      await t.db.execute(sql`select ${"s3cr3t-input-value"}::int`);
      return json({});
    });
    const res = await failing(new Request(`${APP_URL}/x`));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INTERNAL_ERROR");
    expect(logged).toHaveBeenCalledTimes(1);
    const line = logged.mock.calls[0].map(String).join(" ");
    expect(line).toContain("Failed query");
    expect(line).toContain("::int");
    expect(line).toContain("22P02");
    expect(line).not.toContain("s3cr3t-input-value");
  });

  it("오류 요약에는 params 가 없다", () => {
    const error = Object.assign(new Error("Failed query: select $1\nparams: hunter2"), { query: "select $1", params: ["hunter2"] });
    const text = JSON.stringify(describeError(error));
    expect(text).toContain("select $1");
    expect(text).not.toContain("hunter2");
  });
});

describe("9. 봇 방지 토큰은 받은 자리와 묶여 있어야 한다", () => {
  const env = readEnv({ ...process.env, DATABASE_URL: TEST_URL, AUTH_SECRET: TEST_SECRET, APP_URL, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" } as NodeJS.ProcessEnv);
  const expected = { binding: "contact", hostname: "unknot.test", source: "203.0.113.9" };
  const reply = (body: object) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));

  it("운영에서는 cdata 가 비어 있어도 거절한다", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const check = createBotCheck(env);
    reply({ success: true, hostname: "unknot.test" });
    expect(await check.verify("token", expected)).toBe(false);
    reply({ success: true, hostname: "unknot.test", cdata: "" });
    expect(await check.verify("token", expected)).toBe(false);
    reply({ success: true, hostname: "unknot.test", cdata: "other-form" });
    expect(await check.verify("token", expected)).toBe(false);
    reply({ success: true, hostname: "unknot.test", cdata: "contact" });
    expect(await check.verify("token", expected)).toBe(true);
    reply({ success: true, hostname: "evil.test", cdata: "contact" });
    expect(await check.verify("token", expected)).toBe(false);
  });

  it("개발에서는 시험용 키가 cdata 를 주지 않아도 받고, 다른 값이면 거절한다", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const check = createBotCheck(env);
    reply({ success: true });
    expect(await check.verify("token", expected)).toBe(true);
    reply({ success: true, cdata: "other-form" });
    expect(await check.verify("token", expected)).toBe(false);
  });
});

describe("세션 조회 실패는 로그인 안 됨으로 바꾸지 않는다", () => {
  const withSession = (getSession: () => Promise<unknown>) =>
    ({ ...t.app, auth: { ...t.app.auth, api: { ...t.app.auth.api, getSession } } }) as unknown as App;
  const cookie = new Headers({ cookie: "unknot_session=anything" });
  const guarded = (app: App) => route({ access: { kind: "session" }, app: () => app }, async () => json({ ok: true }));

  it("조회가 실패하면 500 이고 로그에 남는다", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = withSession(async () => {
      throw Object.assign(new Error("Failed to get session"), { statusCode: 500, cause: new Error("connection terminated") });
    });
    await expect(resolveSession(broken, cookie)).rejects.toThrow("Failed to get session");
    const res = await guarded(broken)(new Request(`${APP_URL}/x`, { headers: cookie }));
    expect(res.status).toBe(500);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0].map(String).join(" ")).toContain("connection terminated");
  });

  it("세션이 없다는 거절(4xx)과 빈 결과는 로그인 안 됨이다", async () => {
    const refused = withSession(async () => {
      throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    });
    expect(await resolveSession(refused, cookie)).toBeNull();
    expect((await guarded(refused)(new Request(`${APP_URL}/x`, { headers: cookie }))).status).toBe(401);
    expect(await resolveSession(withSession(async () => null), cookie)).toBeNull();
  });
});

describe("2. 수신 메일은 발신 도메인이 확인됐을 때만 계정으로 대한다", () => {
  it("인증 결과는 DMARC 통과이거나 정렬된 SPF·DKIM 통과일 때만 pass 다", () => {
    expect(authOf({ auth: { spf: "pass", dkim: "pass", dmarc: "pass" } })).toBe("pass");
    expect(authOf({ auth: { dkim: "pass", dkimAligned: true } })).toBe("pass");
    expect(authOf({ auth: { spf: "pass", spfAligned: true, dmarc: "none" } })).toBe("pass");
    // 정렬을 모르는 통과는 다른 도메인의 통과일 수 있다.
    expect(authOf({ auth: { spf: "pass", dkim: "pass" } })).toBe("none");
    expect(authOf({ auth: { spf: "pass", dkim: "pass", dkimAligned: false } })).toBe("none");
    expect(authOf({ auth: { spf: "softfail", dkim: "none", dmarc: "none" } })).toBe("none");
    expect(authOf({ auth: null })).toBe("none");
    expect(authOf({})).toBe("none");
    expect(authOf({ auth: { spf: "pass", dkim: "pass", dkimAligned: true, dmarc: "fail" } })).toBe("fail");
    expect(authOf({ auth: { spf: "fail", dkim: "fail" } })).toBe("fail");
  });

  it("확인되지 않은 메일은 From 이 계정의 주소여도 계정에 연결하지 않는다", async () => {
    // 계정 없는 접수를 받지 않는 메일함: 보류
    const held = await receive(mailboxes.closed, { from: "custa@sec.test", auth: { spf: "pass", dkim: "pass" } });
    expect(held).toMatchObject({ status: "held", holdReason: "auth_failed", authResult: "none", ticketId: null });
    const absent = await receive(mailboxes.closed, { from: "custa@sec.test", auth: null });
    expect(absent).toMatchObject({ status: "held", holdReason: "auth_failed", authResult: "none" });

    // 계정 없는 접수를 받는 메일함: 계정 없는 요청자로 접수(고객사는 메일함의 고객사 = 없음)
    const guest = await receive(mailboxes.open, { from: "custa@sec.test", auth: { spf: "pass", dkim: "pass" } });
    expect(guest).toMatchObject({ status: "ticket_created", authResult: "none" });
    const [asGuest] = await t.db.select().from(tickets).where(eq(tickets.id, guest.ticketId!));
    expect(asGuest).toMatchObject({ requesterUserId: null, requesterContact: "email", replyEmail: "custa@sec.test", customerId: null });
    expect(await t.db.select().from(ticketParticipants).where(eq(ticketParticipants.ticketId, asGuest.id))).toHaveLength(0);

    // 담당자 주소는 인증과 상관없이 받지 않는다(이전과 같다)
    expect(await receive(mailboxes.open, { from: "agent@sec.test", auth: null })).toMatchObject({ status: "held", holdReason: "sender_not_allowed" });
  });

  it("확인된 메일은 그 계정을 요청자로 접수한다", async () => {
    const byDmarc = await receive(mailboxes.closed, { from: "custa@sec.test" });
    expect(byDmarc).toMatchObject({ status: "ticket_created", authResult: "pass" });
    const [linked] = await t.db.select().from(tickets).where(eq(tickets.id, byDmarc.ticketId!));
    expect(linked).toMatchObject({ requesterUserId: u.custa.id, requesterContact: "account", replyEmail: null, customerId: customerA });
    const byDkim = await receive(mailboxes.closed, { from: "custa@sec.test", auth: { dkim: "pass", dkimAligned: true } });
    expect(byDkim).toMatchObject({ status: "ticket_created", authResult: "pass" });
  });

  it("회신 토큰이 있어도 확인되지 않은 답장은 참여자의 답변으로 붙이지 않는다", async () => {
    const writer = client({ ip: "198.51.100.203" });
    expect((await signIn(writer, "writer@sec.test")).status).toBe(200);
    const created = await newTicket(writer, "답장 시험");
    expect(created.status).toBe(201);
    const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, created.body.id));
    const to = [`reply+${replyTokenOf(TEST_SECRET, ticket.publicId)}@in.sec.test`];
    const before = await t.db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id));

    const spoofed = await receive(mailboxes.closed, { from: "writer@sec.test", to, auth: { spf: "pass", dkim: "pass" }, text: "꾸민 답장" });
    expect(spoofed).toMatchObject({ status: "held", holdReason: "auth_failed", ticketId: ticket.id });
    expect(await t.db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, ticket.id))).toHaveLength(before.length);

    const real = await receive(mailboxes.closed, { from: "writer@sec.test", to, text: "진짜 답장" });
    expect(real).toMatchObject({ status: "reply_added", ticketId: ticket.id });
    const [reply] = await t.db.select().from(ticketMessages).where(eq(ticketMessages.id, real.ticketMessageId!));
    expect(reply).toMatchObject({ authorUserId: u.writer.id, body: "진짜 답장", via: "email" });

    // 관리자가 확인하고 붙여도 작성자 계정은 적지 않는다.
    const attached = await admin.call(reprocess, "POST", "/x", {
      params: { deliveryId: spoofed.publicId },
      body: { action: "attach", ticketId: ticket.publicId, reason: "전화로 본인 확인" },
    });
    expect(attached.status).toBe(200);
    const [after] = await t.db.select().from(inboundMails).where(eq(inboundMails.id, spoofed.id));
    const [byAdmin] = await t.db.select().from(ticketMessages).where(eq(ticketMessages.id, after.ticketMessageId!));
    expect(byAdmin).toMatchObject({ authorUserId: null, body: "꾸민 답장", via: "email" });
  });
});

describe("8. 소속이 바뀐 계정은 이전 고객사의 티켓을 보지 못한다", () => {
  it("참여 행이 남아 있어도 지금 소속의 티켓만 본다", async () => {
    const first = client({ ip: "198.51.100.204" });
    expect((await signIn(first, "mover@sec.test")).status).toBe(200);
    const created = await newTicket(first, "고객 A 의 요청");
    expect(created.status).toBe(201);
    const ticketId = created.body.id as string;
    expect((await detail(first, ticketId)).status).toBe(200);

    const move = (body: object) => admin.call(patchUser, "PATCH", "/x", { params: { userId: u.mover.publicId }, body });
    expect((await move({ customerId: ids.customerB })).status).toBe(200);
    // 소속이 바뀌면 세션이 끝난다. 다시 로그인한다.
    const second = client({ ip: "198.51.100.205" });
    expect((await signIn(second, "mover@sec.test")).status).toBe(200);
    const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticketId));
    expect(await t.db.select().from(ticketParticipants).where(and(eq(ticketParticipants.ticketId, ticket.id), eq(ticketParticipants.userId, u.mover.id)))).toHaveLength(1);
    expect((await detail(second, ticketId)).status).toBe(404);
    expect((await second.call(listTickets, "GET", "/api/v1/tickets")).body.items).toEqual([]);

    // 직원 요청자로 바뀌어도 고객사 티켓은 보이지 않는다.
    expect((await move({ role: "member" })).status).toBe(200);
    const third = client({ ip: "198.51.100.206" });
    expect((await signIn(third, "mover@sec.test")).status).toBe(200);
    expect((await detail(third, ticketId)).status).toBe(404);

    // 원래 소속으로 돌아오면 다시 보인다.
    expect((await move({ role: "customer", customerId: ids.customerA })).status).toBe(200);
    const fourth = client({ ip: "198.51.100.207" });
    expect((await signIn(fourth, "mover@sec.test")).status).toBe(200);
    expect((await detail(fourth, ticketId)).status).toBe(200);
  });
});

describe("3·4. 비밀번호 변경", () => {
  const expiresAt = () => new Date(t.app.now().getTime() + 86_400_000).toISOString();
  const issue = async (password: string) => {
    const created = await agent.call(createPersonalToken, "POST", "/t", { body: { name: `도구 ${++n}`, scopes: ["tickets:read"], expiresAt: expiresAt(), currentPassword: password } });
    expect(created.status).toBe(201);
    return { id: created.body.id as string, api: client({ token: created.body.token as string, ip: "198.51.100.208" }) };
  };
  const revokeReasons = async (tokenId: string) =>
    (await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, "api_token.revoked"), eq(auditLogs.targetId, tokenId)))).map((row) => (row.after as { reason?: string }).reason);

  it("비밀번호를 바꾸면 개인 토큰이 폐기된다", async () => {
    const token = await issue(PASSWORD);
    expect((await token.api.call(listTickets, "GET", "/api/v1/tickets")).status).toBe(200);
    const changed = await agent.call(changePassword, "POST", "/api/v1/auth/password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    expect(changed.status).toBe(204);
    expect((await token.api.call(listTickets, "GET", "/api/v1/tickets")).status).toBe(401);
    expect(await revokeReasons(token.id)).toEqual(["password_changed"]);
    // 지금 세션은 남는다.
    expect((await agent.call(session, "GET", "/api/v1/auth/session")).status).toBe(200);
  });

  it("비밀번호를 재설정해도 개인 토큰이 폐기된다", async () => {
    const token = await issue(NEW_PASSWORD);
    expect((await token.api.call(listTickets, "GET", "/api/v1/tickets")).status).toBe(200);
    const caller = client({ ip: "198.51.100.209" });
    expect((await caller.call(resetRequest, "POST", "/api/v1/auth/password-reset/request", { body: { email: "agent@sec.test" } })).status).toBe(202);
    const [reset] = await t.db.select().from(passwordResets).where(eq(passwordResets.userId, u.agent.id)).orderBy(desc(passwordResets.id)).limit(1);
    const confirmed = await caller.call(resetConfirm, "POST", "/api/v1/auth/password-reset/confirm", {
      body: { token: derivedToken(TEST_SECRET, "password_reset", reset.tokenNonce), newPassword: PASSWORD },
    });
    expect(confirmed.status).toBe(204);
    expect((await token.api.call(listTickets, "GET", "/api/v1/tickets")).status).toBe(401);
    expect(await revokeReasons(token.id)).toEqual(["password_reset"]);
    expect((await signIn(agent, "agent@sec.test")).status).toBe(200);
  });

  it("현재 비밀번호를 여러 번 틀리면 로그인과 같은 차단이 걸린다", async () => {
    const member = client({ ip: "198.51.100.213" });
    expect((await signIn(member, "member@sec.test")).status).toBe(200);
    const attempt = (currentPassword: string) => member.call(changePassword, "POST", "/api/v1/auth/password", { body: { currentPassword, newPassword: NEW_PASSWORD } });
    for (let i = 0; i < 5; i += 1) {
      const wrong = await attempt(`wrong password ${i}`);
      // 5회째부터 지연이 걸린다. 그 전의 실패는 모두 같은 응답이다.
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
    }
    expect((await t.db.select().from(loginThrottles)).some((row) => row.scope === "account_source" && row.failedCount >= 5)).toBe(true);
    // 맞는 비밀번호도 기다려야 한다.
    const blocked = await attempt(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("LOGIN_LOCKED");
    expect(blocked.body.error.retryAt).toBeTruthy();
    // 비밀번호는 바뀌지 않았다.
    expect((await signIn(client({ ip: "198.51.100.214" }), "member@sec.test", NEW_PASSWORD)).status).not.toBe(200);
  });
});

// 시계를 돌리므로 맨 뒤에 둔다.
describe("1. customer 가 아닌 역할의 초대는 다시 인증한 세션만 한다", () => {
  it("다시 인증 기간이 지나면 REAUTH_REQUIRED 이고, 고객 초대와 취소는 그대로 된다", async () => {
    expect((await confirmPassword(admin)).status).toBe(204);
    const fresh = await invite(admin, { email: "new-admin@sec.test", role: "admin" });
    expect(fresh.status).toBe(201);

    t.advance(11 * 60_000);
    for (const body of [
      { email: "a2@sec.test", role: "admin" },
      { email: "a3@sec.test", role: "agent" },
      { email: "a4@sec.test", role: "member" },
      { email: "a5@sec.test", role: "customer_admin", customerId: ids.customerA },
    ]) {
      const late = await invite(admin, body);
      expect(late.status, body.role).toBe(403);
      expect(late.body.error.code).toBe("REAUTH_REQUIRED");
    }
    const resendLate = await admin.call(resendInvitation, "POST", "/x", { params: { id: fresh.body.id } });
    expect(resendLate.body.error.code).toBe("REAUTH_REQUIRED");

    // 고객 초대는 관리자도 담당자도 다시 인증 없이 한다.
    const customerInvite = await invite(admin, { email: "c1@sec.test", role: "customer", customerId: ids.customerA });
    expect(customerInvite.status).toBe(201);
    expect((await invite(agent, { email: "c2@sec.test", role: "customer", customerId: ids.customerA })).status).toBe(201);
    expect((await admin.call(resendInvitation, "POST", "/x", { params: { id: customerInvite.body.id } })).status).toBe(201);
    // 담당자는 다시 인증해도 고객이 아닌 역할을 초대하지 못한다.
    expect((await invite(agent, { email: "a6@sec.test", role: "member" })).body.error.code).toBe("ACTION_NOT_ALLOWED");

    // 다시 인증하면 된다.
    expect((await confirmPassword(admin)).status).toBe(204);
    expect((await invite(admin, { email: "a2@sec.test", role: "admin" })).status).toBe(201);
    const resent = await admin.call(resendInvitation, "POST", "/x", { params: { id: fresh.body.id } });
    expect(resent.status).toBe(201);

    // 취소는 권한을 줄이는 동작이라 묻지 않는다.
    t.advance(11 * 60_000);
    expect((await admin.call(revokeInvitation, "POST", "/x", { params: { id: resent.body.id } })).status).toBe(204);
  });
});
