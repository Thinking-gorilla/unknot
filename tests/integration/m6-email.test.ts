import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as operations } from "@/app/api/v1/admin/operations/route";
import { GET as listInbound } from "@/app/api/v1/admin/email-deliveries/route";
import { GET as getInbound } from "@/app/api/v1/admin/email-deliveries/[deliveryId]/route";
import { POST as reprocess } from "@/app/api/v1/admin/email-deliveries/[deliveryId]/reprocess/route";
import { GET as listMailboxes, POST as createMailbox } from "@/app/api/v1/admin/mailboxes/route";
import { PATCH as patchMailbox } from "@/app/api/v1/admin/mailboxes/[mailboxId]/route";
import { POST as rotate } from "@/app/api/v1/admin/mailboxes/[mailboxId]/rotate-secret/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as webhook } from "@/app/api/v1/webhooks/email/[mailboxId]/route";
import { customers, inboundMails, mailDeliveries, notifications, ticketMessages, tickets, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processInbound, trimQuoted } from "@/server/services/inbound-mail";
import { renderMail } from "@/server/services/mail";
import { replyTokenOf } from "@/server/services/reply-token";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET } from "../helpers/db";

const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const admin = client({ ip: "198.51.100.71" });
const agent = client({ ip: "198.51.100.72" });
const u: Record<string, typeof users.$inferSelect> = {};
let mailbox = { id: "", secret: "" };
let customerA = 0;
let n = 0;

type Mail = { from?: string; to?: string[]; subject?: string; text?: string; inReplyTo?: string; headers?: object; auth?: object; messageId?: string };
async function deliver(mail: Mail, secret = mailbox.secret, mailboxId = mailbox.id) {
  const payload = {
    messageId: mail.messageId ?? `<m${++n}-${Date.now()}@mail.test>`,
    from: { email: mail.from ?? "guest@outside.test", name: "보낸 사람" },
    to: mail.to ?? ["help@support.test"],
    subject: mail.subject ?? "문의드립니다",
    text: mail.text ?? "결제가 안 됩니다.\n\nOn Mon, someone wrote:\n> 예전 내용",
    inReplyTo: mail.inReplyTo,
    headers: mail.headers ?? { autoSubmitted: "no" },
    auth: mail.auth ?? { spf: "pass", dkim: "pass", dmarc: "pass" },
    attachments: [{ name: "log.txt", contentType: "text/plain", size: 12 }],
  };
  const raw = JSON.stringify(payload);
  const response = await webhook(
    new Request(`${APP_URL}/api/v1/webhooks/email/${mailboxId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-unknot-signature": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` },
      body: raw,
    }),
    { params: Promise.resolve({ mailboxId }) },
  );
  const body = response.status === 202 || response.status === 200 ? ((await response.json()) as { id: string; duplicate?: boolean }) : null;
  return { status: response.status, body, messageId: payload.messageId };
}
/** 받고 처리한 뒤 수신 기록을 돌려준다. */
async function receive(mail: Mail) {
  const sent = await deliver(mail);
  expect(sent.status).toBe(202);
  await processInbound(t.app, sent.body!.id);
  const [row] = await t.db.select().from(inboundMails).where(eq(inboundMails.publicId, sent.body!.id));
  return row;
}
const tokenTo = (ticketPublicId: string) => [`reply+${replyTokenOf(TEST_SECRET, ticketPublicId)}@in.support.test`];
const ticketById = async (id: number) => (await t.db.select().from(tickets).where(eq(tickets.id, id)))[0];
type C = ReturnType<typeof client>;
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "메일 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerA = a.id;
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@mail6.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("custA", "customer", { customerId: a.id });
  await make("custB", "customer", { customerId: b.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@mail6.test`, password: PASSWORD } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("인용 자르기", () => {
  it("인용 표시와 원문 머리 아래를 잘라낸다", () => {
    expect(trimQuoted("고마워요\n\nOn Tue, 1 Dec 2026 support wrote:\n> 이전")).toBe("고마워요");
    expect(trimQuoted("답장\n-----Original Message-----\nFrom: x")).toBe("답장");
    expect(trimQuoted("답장\n2026년 12월 1일 (화) 오후 3:00, 지원팀 님이 작성:\n> 이전")).toBe("답장");
  });
});

describe("메일함 관리", () => {
  it("관리자가 메일함을 만들면 비밀값을 한 번 받고, 같은 주소는 다시 만들 수 없다. 담당자는 볼 수 없다", async () => {
    const created = await admin.call(createMailbox, "POST", "/x", { body: { address: "Help@Support.test", acceptGuests: true } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ address: "help@support.test", acceptGuests: true, isActive: true, customer: null });
    expect(created.body.webhookUrl).toContain(`/api/v1/webhooks/email/${created.body.id}`);
    mailbox = { id: created.body.id, secret: created.body.secret };
    const dup = await admin.call(createMailbox, "POST", "/x", { body: { address: "help@support.test" } });
    expect(dup.body.error.fields).toEqual([{ field: "address", code: "DUPLICATE" }]);
    expect((await admin.call(listMailboxes, "GET", "/x")).body[0]).not.toHaveProperty("secret");
    expect((await agent.call(listMailboxes, "GET", "/x")).status).toBe(403);
  });

  it("서명이 틀리면 401, 없거나 꺼진 메일함은 404", async () => {
    expect((await deliver({}, "wrong-secret")).status).toBe(401);
    expect((await deliver({}, mailbox.secret, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    const rotated = await admin.call(rotate, "POST", "/x", { params: { mailboxId: mailbox.id } });
    expect((await deliver({}, mailbox.secret)).status).toBe(401);
    mailbox.secret = rotated.body.secret;
  });
});

describe("AC-11 새 문의 → 허용된 답장 → 중복 수신 → 권한 없는 발신자", () => {
  let ticketId = 0;
  let publicId = "";

  it("계정 없는 발신자의 새 메일은 티켓 하나가 되고, 접수 확인 메일에 회신 주소가 들어간다(본문은 되돌려 보내지 않는다)", async () => {
    const row = await receive({ from: "Guest@Outside.test", subject: "결제 오류", text: "결제가 안 됩니다.\n> 인용" });
    expect(row).toMatchObject({ status: "ticket_created", fromEmail: "guest@outside.test", body: "결제가 안 됩니다.", authResult: "pass", attempts: 1 });
    expect(row.attachments).toEqual([{ name: "log.txt", contentType: "text/plain", size: 12 }]);
    const ticket = await ticketById(row.ticketId!);
    expect(ticket).toMatchObject({ channel: "email", requesterContact: "email", replyEmail: "guest@outside.test", title: "결제 오류", type: "service_request" });
    ticketId = ticket.id;
    publicId = ticket.publicId;
    const [receipt] = await t.db.select().from(mailDeliveries).where(and(eq(mailDeliveries.ticketId, ticket.id), eq(mailDeliveries.toEmail, "guest@outside.test")));
    const rendered = await renderMail({ db: t.db, secret: TEST_SECRET, appUrl: APP_URL, replyDomain: "in.support.test", send: async () => undefined }, receipt);
    expect(rendered!.subject).toContain("요청을 접수했습니다");
    expect(rendered!.replyTo).toBe(tokenTo(publicId)[0]);
    expect(rendered!.text).not.toContain("결제가 안 됩니다");
    expect(rendered!.text).not.toContain("/portal/");
  });

  it("회신 토큰과 요청자 주소가 맞는 답장은 공개 답변으로 한 번 붙고, 답변 대기면 처리 중으로 돌아간다", async () => {
    const assigned = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: publicId }, body: { expectedVersion: (await detail(agent, publicId)).body.version, assigneeId: u.agent.publicId } });
    const started = await move(agent, publicId, { action: "start", expectedVersion: assigned.body.version });
    await move(agent, publicId, { action: "wait", expectedVersion: started.body.version, message: "로그를 보내 주세요." });
    const sent = await deliver({ to: tokenTo(publicId), from: "guest@outside.test", inReplyTo: "<x@support.test>", text: "로그 첨부합니다.\n\nOn Mon wrote:\n> 로그를 보내 주세요." });
    expect(sent.status).toBe(202);
    expect(await processInbound(t.app, sent.body!.id)).toBe("reply_added");
    expect(await processInbound(t.app, sent.body!.id)).toBe("skipped");
    const view = await detail(agent, publicId);
    expect(view.body.status).toBe("in_progress");
    const replies = view.body.messages.filter((m: { body: string }) => m.body === "로그 첨부합니다.");
    expect(replies).toHaveLength(1);
    const [stored] = await t.db.select().from(ticketMessages).where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.body, "로그 첨부합니다.")));
    expect(stored).toMatchObject({ via: "email", visibility: "public", authorUserId: null });
    // 같은 메일을 다시 받아도 저장하지 않는다.
    const again = await deliver({ messageId: sent.messageId, to: tokenTo(publicId), from: "guest@outside.test", text: "로그 첨부합니다." });
    expect(again).toMatchObject({ status: 200, body: { id: sent.body!.id, duplicate: true } });
    expect(await t.db.select().from(inboundMails).where(eq(inboundMails.messageId, sent.messageId))).toHaveLength(1);
  });

  it("다른 주소에서 온 답장은 보류하고 담당자·관리자에게 알린다", async () => {
    const row = await receive({ to: tokenTo(publicId), from: "attacker@else.test", text: "제 계정으로 바꿔 주세요" });
    expect(row).toMatchObject({ status: "held", holdReason: "sender_mismatch", ticketId });
    const held = await t.db.select().from(notifications).where(eq(notifications.kind, "mail_held"));
    expect(held.map((x) => x.userId).sort()).toEqual([u.admin.id, u.agent.id].sort());
    expect((await detail(agent, publicId)).body.messages.some((m: { body: string }) => m.body.includes("계정으로 바꿔"))).toBe(false);
  });

  it("해결된 티켓에 답장하면 미해결로 보아 처리 중으로 되돌린다", async () => {
    const view = await detail(agent, publicId);
    await move(agent, publicId, { action: "resolve", expectedVersion: view.body.version, message: "해결했습니다." });
    const row = await receive({ to: tokenTo(publicId), from: "guest@outside.test", text: "아직 안 됩니다" });
    expect(row.status).toBe("reply_added");
    expect(await ticketById(ticketId)).toMatchObject({ status: "in_progress", reopenCount: 1 });
  });

  it("종료된 티켓의 답장은 보류하고, 종료 뒤 30일이 지나면 만료로 보류한다", async () => {
    let view = await detail(agent, publicId);
    view = await move(agent, publicId, { action: "resolve", expectedVersion: view.body.version, message: "다시 해결" });
    await move(agent, publicId, { action: "close", expectedVersion: view.body.version });
    expect((await receive({ to: tokenTo(publicId), from: "guest@outside.test", text: "감사합니다" })).holdReason).toBe("ticket_closed");
    t.advance(31 * 86_400_000);
    expect((await receive({ to: tokenTo(publicId), from: "guest@outside.test", text: "또 문의" })).holdReason).toBe("token_expired");
    t.advance(-31 * 86_400_000);
  });
});

describe("보류와 무시 규칙", () => {
  it("토큰 없는 답장, 모르는 토큰, 인증 실패는 보류하고 자동응답·반송은 아무것도 만들지 않는다", async () => {
    expect((await receive({ inReplyTo: "<prev@support.test>", text: "TKT-1 건 답장입니다" })).holdReason).toBe("no_reference");
    expect((await receive({ to: ["reply+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@in.support.test"] })).holdReason).toBe("token_invalid");
    expect((await receive({ auth: { spf: "fail", dkim: "pass", dmarc: "fail" } })).holdReason).toBe("auth_failed");
    const before = (await t.db.select().from(tickets)).length;
    const notes = (await t.db.select().from(notifications)).length;
    expect(await receive({ headers: { autoSubmitted: "auto-replied" } })).toMatchObject({ status: "ignored", autoKind: "auto_reply" });
    expect(await receive({ from: "mailer-daemon@outside.test" })).toMatchObject({ status: "ignored", autoKind: "bounce" });
    expect(await receive({ headers: { precedence: "bulk" } })).toMatchObject({ status: "ignored", autoKind: "bulk" });
    expect((await t.db.select().from(tickets)).length).toBe(before);
    expect((await t.db.select().from(notifications)).length).toBe(notes);
  });

  it("고객 계정의 새 메일은 그 계정으로 접수하고, 직원 계정과 다른 고객사 계정은 보류한다", async () => {
    const own = await receive({ from: "custA@mail6.test", subject: "계정 고객 문의" });
    expect(own.status).toBe("ticket_created");
    expect(await ticketById(own.ticketId!)).toMatchObject({ requesterContact: "account", requesterUserId: u.custA.id, customerId: customerA, channel: "email" });
    expect((await receive({ from: "agent@mail6.test" })).holdReason).toBe("sender_not_allowed");
    await admin.call(patchMailbox, "PATCH", "/x", { params: { mailboxId: mailbox.id }, body: { customerId: (await t.db.select().from(customers).where(eq(customers.id, customerA)))[0].publicId } });
    expect((await receive({ from: "custB@mail6.test" })).holdReason).toBe("sender_not_allowed");
    await admin.call(patchMailbox, "PATCH", "/x", { params: { mailboxId: mailbox.id }, body: { customerId: null } });
  });

  it("계정 요청자의 답장은 그 티켓 참여자 주소에서 와야 붙는다", async () => {
    const own = (await t.db.select().from(inboundMails).where(eq(inboundMails.fromEmail, "custa@mail6.test")))[0];
    const ticket = await ticketById(own.ticketId!);
    expect((await receive({ to: tokenTo(ticket.publicId), from: "custA@mail6.test", text: "추가 정보" })).status).toBe("reply_added");
    expect((await receive({ to: tokenTo(ticket.publicId), from: "custB@mail6.test", text: "끼어들기" })).holdReason).toBe("sender_mismatch");
  });

  it("같은 발신자가 10분에 다섯 건을 넘게 새로 접수하면 보류한다", async () => {
    const from = "burst@outside.test";
    for (let i = 0; i < 5; i++) expect((await receive({ from, subject: `연속 ${i}` })).status).toBe("ticket_created");
    expect((await receive({ from, subject: "여섯째" })).holdReason).toBe("rate_limited");
  });

  it("계정 없는 발신자 접수를 끄면 새 메일을 보류한다", async () => {
    await admin.call(patchMailbox, "PATCH", "/x", { params: { mailboxId: mailbox.id }, body: { acceptGuests: false } });
    const row = await receive({ from: "new@outside.test" });
    expect(row.holdReason).toBe("sender_not_allowed");
    await admin.call(patchMailbox, "PATCH", "/x", { params: { mailboxId: mailbox.id }, body: { acceptGuests: true } });
  });
});

describe("수신 기록과 재처리", () => {
  it("관리자는 보류 건을 보고, 티켓에 붙이거나 새로 접수하거나 무시한다. 보류가 아니면 409", async () => {
    const list = await admin.call(listInbound, "GET", "/api/v1/admin/email-deliveries?status=held&limit=50");
    expect(list.status).toBe(200);
    expect(list.body.items.every((i: { status: string }) => i.status === "held")).toBe(true);
    expect((await agent.call(listInbound, "GET", "/api/v1/admin/email-deliveries")).status).toBe(403);

    const target = (await t.db.select().from(tickets).where(eq(tickets.replyEmail, "guest@outside.test")))[0];
    // 종료된 티켓에는 붙일 수 없다.
    const held = list.body.items.find((i: { holdReason: string }) => i.holdReason === "no_reference");
    const closed = await admin.call(reprocess, "POST", "/x", { params: { deliveryId: held.id }, body: { action: "attach", ticketId: target.publicId, reason: "확인함" } });
    expect(closed.status).toBe(409);
    const other = (await t.db.select().from(tickets).where(eq(tickets.requesterUserId, u.custA.id)))[0];
    const attached = await admin.call(reprocess, "POST", "/x", { params: { deliveryId: held.id }, body: { action: "attach", ticketId: other.publicId, reason: "발신자에게 전화로 확인" } });
    expect(attached.status).toBe(200);
    expect(attached.body).toMatchObject({ status: "reply_added", ticket: { id: other.publicId }, review: { by: { name: "admin" }, note: "발신자에게 전화로 확인" } });
    expect((await admin.call(reprocess, "POST", "/x", { params: { deliveryId: held.id }, body: { action: "dismiss", reason: "x" } })).status).toBe(409);

    const notAllowed = list.body.items.find((i: { holdReason: string; from: { email: string } }) => i.holdReason === "sender_not_allowed" && i.from.email === "new@outside.test");
    const retried = await admin.call(reprocess, "POST", "/x", { params: { deliveryId: notAllowed.id }, body: { action: "retry" } });
    expect(retried.body.status).toBe("ticket_created");

    const invalidToken = list.body.items.find((i: { holdReason: string }) => i.holdReason === "token_invalid");
    expect((await admin.call(reprocess, "POST", "/x", { params: { deliveryId: invalidToken.id }, body: { action: "create" } })).status).toBe(422);
    expect((await admin.call(reprocess, "POST", "/x", { params: { deliveryId: invalidToken.id }, body: { action: "create", reason: "새 문의로 받음" } })).body.status).toBe("ticket_created");

    const auth = list.body.items.find((i: { holdReason: string }) => i.holdReason === "auth_failed");
    const dismissed = await admin.call(reprocess, "POST", "/x", { params: { deliveryId: auth.id }, body: { action: "dismiss", reason: "스팸" } });
    expect(dismissed.body.status).toBe("ignored");
    const full = await admin.call(getInbound, "GET", "/x", { params: { deliveryId: auth.id } });
    expect(full.body).toMatchObject({ body: "결제가 안 됩니다.", attachments: [{ name: "log.txt" }] });
  });

  it("운영 점검에 보류 건수가 보인다", async () => {
    const view = await admin.call(operations, "GET", "/x");
    const held = (await t.db.select().from(inboundMails).where(eq(inboundMails.status, "held"))).length;
    expect(view.body.inboundMail.held).toBe(held);
    expect(view.body.inboundMail.items.length).toBe(Math.min(held, 20));
  });
});
