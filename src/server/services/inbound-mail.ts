import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { customers, inboundMails, mailboxes, ticketParticipants, tickets, users, type HoldReason, type InboundStatus } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { email, text, uuid } from "../http/input";
import { verifyWebhookSignature } from "../integrations/github";
import { MAIL_INBOUND_QUEUE, MAIL_RETRY } from "../integrations/queue";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { adminIds, canSee, handlersOf, notify } from "./notify";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { mailboxSecretOf, replyTokenHash, replyTokenIn } from "./reply-token";
import { addEmailReply } from "./ticket-ops";
import { checkTicketFields, insertTicket, routeNewTicket, ticketNumber } from "./tickets";

/** 이메일 접수·회신(코드·상태 정의서 13장, API 명세 17장). */

const DAY_MS = 86_400_000;
const TOKEN_TTL_MS = 30 * DAY_MS;
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT = 5;
const MAX_BODY = 20000;
const NO_ID = "00000000-0000-0000-0000-000000000000";

// ── 수신 ───────────────────────────────────────────────────────

const authValue = z.enum(["pass", "fail", "none", "neutral", "softfail", "temperror", "permerror"]).nullish();
export const inboundPayload = z.object({
  messageId: z.string().trim().min(1).max(500),
  from: z.object({ email, name: z.string().trim().max(200).nullish() }),
  to: z.array(z.string().trim().max(320)).min(1).max(50),
  subject: z.string().max(2000).nullish(),
  text: z.string().max(500_000).nullish(),
  inReplyTo: z.string().max(500).nullish(),
  headers: z.object({ autoSubmitted: z.string().max(100).nullish(), precedence: z.string().max(100).nullish(), contentType: z.string().max(200).nullish() }).nullish(),
  // spfAligned·dkimAligned: 그 검사를 통과한 도메인이 From 의 도메인과 정렬되는지(어댑터가 안다면 보낸다).
  auth: z.object({ spf: authValue, dkim: authValue, dmarc: authValue, spfAligned: z.boolean().nullish(), dkimAligned: z.boolean().nullish() }).nullish(),
  attachments: z.array(z.object({ name: z.string().max(255), contentType: z.string().max(100), size: z.number().int().min(0) })).max(50).nullish(),
});
type Payload = z.infer<typeof inboundPayload>;

/** 인용과 원문 전달 부분을 잘라낸다(코드·상태 정의서 13.1). */
export function trimQuoted(textBody: string) {
  const out: string[] = [];
  for (const line of textBody.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .+wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^\s*20\d\d.+작성:\s*$/.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim().slice(0, MAX_BODY);
}

function autoKindOf(p: Payload): "auto_reply" | "bounce" | "bulk" | null {
  const local = p.from.email.split("@")[0];
  const type = p.headers?.contentType?.toLowerCase() ?? "";
  if (local === "mailer-daemon" || local === "postmaster" || type.includes("multipart/report") || type.includes("delivery-status")) return "bounce";
  const precedence = p.headers?.precedence?.toLowerCase().trim();
  if (precedence === "auto_reply") return "auto_reply";
  if (precedence === "bulk" || precedence === "list" || precedence === "junk") return "bulk";
  const auto = p.headers?.autoSubmitted?.toLowerCase().trim();
  if (auto && auto !== "no") return "auto_reply";
  return null;
}

/**
 * 공급자가 알려 준 발신 도메인 인증 결과(API 명세 17.1).
 * pass 는 From 주소의 도메인이 확인됐다는 뜻이어야 한다: DMARC 통과, 또는 SPF·DKIM 가운데 하나가 통과하고
 * 그 도메인이 From 과 정렬됨. 정렬을 모르는 SPF·DKIM 통과는 다른 도메인의 통과일 수 있어 pass 로 보지 않는다.
 * pass 가 아니면 From 주소를 그 주소의 계정으로 대하지 않는다(classify).
 */
export function authOf(p: Pick<Payload, "auth">): "pass" | "fail" | "none" {
  const a = p.auth;
  if (!a) return "none";
  if (a.dmarc === "fail" || (a.spf === "fail" && a.dkim === "fail")) return "fail";
  if (a.dmarc === "pass" || (a.spf === "pass" && a.spfAligned === true) || (a.dkim === "pass" && a.dkimAligned === true)) return "pass";
  return "none";
}

/** 웹훅. 서명을 원문으로 확인하고 저장한 뒤 같은 트랜잭션에서 큐에 넣는다. */
export async function receiveEmail(app: App, mailboxPublicId: string, raw: Uint8Array, signature: string | null) {
  if (!uuid.safeParse(mailboxPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const [mailbox] = await app.db.select().from(mailboxes).where(eq(mailboxes.publicId, mailboxPublicId));
  if (!mailbox || !mailbox.isActive) throw fail("RESOURCE_NOT_FOUND");
  if (!verifyWebhookSignature(mailboxSecretOf(app.env.AUTH_SECRET, mailbox.publicId, mailbox.secretVersion), raw, signature)) throw fail("AUTH_REQUIRED");
  let parsed: Payload;
  try {
    const result = inboundPayload.safeParse(JSON.parse(Buffer.from(raw).toString("utf8")));
    if (!result.success) throw new Error("invalid");
    parsed = result.data;
  } catch {
    throw fail("INVALID_REQUEST");
  }
  const token = replyTokenIn(parsed.to);
  return app.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(inboundMails)
      .values({
        mailboxId: mailbox.id,
        messageId: parsed.messageId,
        fromEmail: parsed.from.email,
        fromName: parsed.from.name?.slice(0, 200) || null,
        subject: (parsed.subject ?? "").trim().slice(0, 500) || "(제목 없음)",
        body: trimQuoted(parsed.text ?? ""),
        replyTokenHash: token ? replyTokenHash(token) : null,
        inReplyTo: parsed.inReplyTo || null,
        authResult: authOf(parsed),
        autoKind: autoKindOf(parsed),
        attachments: parsed.attachments ?? [],
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [same] = await tx.select().from(inboundMails).where(and(eq(inboundMails.mailboxId, mailbox.id), eq(inboundMails.messageId, parsed.messageId)));
      return { created: false, id: same.publicId };
    }
    await app.queue.send(tx, MAIL_INBOUND_QUEUE, { inboundId: row.publicId }, { retry: MAIL_RETRY });
    return { created: true, id: row.publicId };
  });
}

// ── 처리 ───────────────────────────────────────────────────────

type Inbound = typeof inboundMails.$inferSelect;
type Mailbox = typeof mailboxes.$inferSelect;
type Outcome = { status: InboundStatus; holdReason?: HoldReason; ticketId?: number | null; ticketMessageId?: number | null };

async function userByEmail(tx: Db, organizationId: number, address: string) {
  const [user] = await tx
    .select()
    .from(users)
    .where(and(eq(users.organizationId, organizationId), sql`lower(${users.email}) = ${address.toLowerCase()}`, eq(users.status, "active"), eq(users.isServiceAccount, false)));
  return user ?? null;
}

async function replyOutcome(app: App, tx: Tx, mailbox: Mailbox, mail: Inbound): Promise<Outcome> {
  const [ticket] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.replyTokenHash, mail.replyTokenHash!), eq(tickets.organizationId, mailbox.organizationId)))
    .for("update");
  if (!ticket) return { status: "held", holdReason: "token_invalid" };
  if (ticket.status === "closed") {
    const expired = !ticket.closedAt || app.now().getTime() - ticket.closedAt.getTime() > TOKEN_TTL_MS;
    return { status: "held", holdReason: expired ? "token_expired" : "ticket_closed", ticketId: ticket.id };
  }
  let authorUserId: number | null = null;
  if (ticket.requesterContact === "email") {
    if (ticket.replyEmail?.toLowerCase() !== mail.fromEmail) return { status: "held", holdReason: "sender_mismatch", ticketId: ticket.id };
  } else {
    const user = await userByEmail(tx, mailbox.organizationId, mail.fromEmail);
    const [participant] = user
      ? await tx.select().from(ticketParticipants).where(and(eq(ticketParticipants.ticketId, ticket.id), eq(ticketParticipants.userId, user.id)))
      : [];
    // 참여 행이 있어도 지금 그 티켓을 볼 수 없는 계정(소속이 바뀐 계정)의 답장은 받지 않는다.
    if (!user || !participant || !(await canSee(tx, user, ticket.id))) return { status: "held", holdReason: "sender_mismatch", ticketId: ticket.id };
    // 발신 도메인이 확인된 메일만 그 계정의 답변으로 붙인다. 확인되지 않았으면 담당자가 보고 정한다.
    if (mail.authResult !== "pass") return { status: "held", holdReason: "auth_failed", ticketId: ticket.id };
    authorUserId = user.id;
  }
  const message = await addEmailReply(app, tx, ticket, authorUserId, mail.body || "(본문 없음)");
  return { status: "reply_added", ticketId: ticket.id, ticketMessageId: message.id };
}

async function newTicketOutcome(app: App, tx: Tx, mailbox: Mailbox, mail: Inbound): Promise<Outcome> {
  const user = await userByEmail(tx, mailbox.organizationId, mail.fromEmail);
  let requesterUserId: number | null = null;
  let customerId = mailbox.customerId;
  if (user) {
    if (user.role === "customer" || user.role === "customer_admin") {
      if (mailbox.customerId && user.customerId !== mailbox.customerId) return { status: "held", holdReason: "sender_not_allowed" };
    } else if (user.role !== "member") {
      return { status: "held", holdReason: "sender_not_allowed" };
    }
    if (mail.authResult === "pass") {
      customerId = user.role === "member" ? null : user.customerId;
      requesterUserId = user.id;
    } else if (!mailbox.acceptGuests) {
      // From 은 계정의 주소지만 발신 도메인이 확인되지 않았다. 계정에 연결하지 않고, 계정 없는 접수도 받지 않는 메일함이면 보류한다.
      return { status: "held", holdReason: "auth_failed" };
    }
    // 확인되지 않았고 계정 없는 접수를 받는 메일함이면 아래에서 계정 없는 요청자로 접수한다(고객사는 메일함의 고객사).
  } else if (!mailbox.acceptGuests) {
    return { status: "held", holdReason: "sender_not_allowed" };
  }
  const [recent] = await tx
    .select({ n: count() })
    .from(inboundMails)
    .where(
      and(
        eq(inboundMails.mailboxId, mailbox.id),
        eq(inboundMails.fromEmail, mail.fromEmail),
        eq(inboundMails.status, "ticket_created"),
        gte(inboundMails.processedAt, new Date(app.now().getTime() - RATE_WINDOW_MS)),
      ),
    );
  if (recent.n >= RATE_LIMIT) return { status: "held", holdReason: "rate_limited" };

  const checked = await checkTicketFields(tx, mailbox.organizationId, { type: "service_request", title: mail.subject.slice(0, 200), body: mail.body || "(본문 없음)" });
  const ticket = await insertTicket(tx, {
    ...checked,
    organizationId: mailbox.organizationId,
    customerId,
    channel: "email",
    requesterUserId,
    replyEmail: requesterUserId ? null : mail.fromEmail,
  });
  await routeNewTicket(app, tx, ticket);
  if (!requesterUserId) {
    // 접수 확인. 제출한 본문은 되돌려 보내지 않는다(FSD §8 계정 없는 요청자 안내).
    await notify(app, tx, { kind: "ticket_received", organizationId: ticket.organizationId, userIds: [], ticket, replyEmail: mail.fromEmail, detail: {} });
  }
  await audit(
    tx,
    { system: true, organizationId: mailbox.organizationId },
    { action: "ticket.created", targetType: "ticket", targetId: ticket.publicId, after: { channel: "email", inboundMail: mail.publicId } },
  );
  return { status: "ticket_created", ticketId: ticket.id };
}

async function classify(app: App, tx: Tx, mailbox: Mailbox, mail: Inbound, forceNew = false): Promise<Outcome> {
  if (mail.autoKind) return { status: "ignored" };
  if (mail.authResult === "fail") return { status: "held", holdReason: "auth_failed" };
  if (!forceNew && mail.replyTokenHash) return replyOutcome(app, tx, mailbox, mail);
  if (!forceNew && mail.inReplyTo) return { status: "held", holdReason: "no_reference" };
  return newTicketOutcome(app, tx, mailbox, mail);
}

async function finish(app: App, tx: Tx, mailbox: Mailbox, mail: Inbound, outcome: Outcome) {
  const [row] = await tx
    .update(inboundMails)
    .set({
      status: outcome.status,
      holdReason: outcome.holdReason ?? null,
      ticketId: outcome.ticketId ?? mail.ticketId,
      ticketMessageId: outcome.ticketMessageId ?? null,
      attempts: mail.attempts + 1,
      processedAt: app.now(),
    })
    .where(eq(inboundMails.id, mail.id))
    .returning();
  if (outcome.status === "held") {
    // 연결 티켓의 담당자와 관리자에게 알린다. 티켓을 모르면 관리자에게만(코드·상태 정의서 13.6).
    const [ticket] = outcome.ticketId ? await tx.select().from(tickets).where(eq(tickets.id, outcome.ticketId)) : [];
    const ids = [...(ticket ? await handlersOf(tx, ticket) : []), ...(await adminIds(tx, mailbox.organizationId))];
    await notify(app, tx, { kind: "mail_held", organizationId: mailbox.organizationId, userIds: ids, ticket: ticket ?? undefined, detail: { reason: outcome.holdReason, inboundId: mail.publicId } });
  }
  return row;
}

async function lockInbound(tx: Tx, publicId: string) {
  const [mail] = await tx.select().from(inboundMails).where(eq(inboundMails.publicId, publicId)).for("update");
  if (!mail) return null;
  const [mailbox] = await tx.select().from(mailboxes).where(eq(mailboxes.id, mail.mailboxId));
  return { mail, mailbox };
}

/** 워커가 부른다. 받은 상태인 메일만 처리하고 결과를 남긴다. */
export async function processInbound(app: App, inboundPublicId: string) {
  return app.db.transaction(async (tx) => {
    const found = await lockInbound(tx, inboundPublicId);
    if (!found || found.mail.status !== "received") return "skipped" as const;
    const row = await finish(app, tx, found.mailbox, found.mail, await classify(app, tx, found.mailbox, found.mail));
    return row.status;
  });
}

// ── 관리자: 메일함 ─────────────────────────────────────────────

export const mailboxInput = z.strictObject({ address: email, customerId: uuid.nullable().optional(), acceptGuests: z.boolean().optional() });
export const mailboxPatch = z.strictObject({ customerId: uuid.nullable().optional(), acceptGuests: z.boolean().optional(), isActive: z.boolean().optional() });

async function customerIdOf(db: Db, organizationId: number, publicId: string | null | undefined) {
  if (!publicId) return null;
  const [row] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.publicId, publicId), eq(customers.organizationId, organizationId)));
  if (!row) throw invalid("customerId", "NOT_ALLOWED");
  return row.id;
}

async function mailboxView(app: App, mailbox: Mailbox) {
  const [customer] = mailbox.customerId ? await app.db.select().from(customers).where(eq(customers.id, mailbox.customerId)) : [];
  return {
    id: mailbox.publicId,
    address: mailbox.address,
    customer: customer ? { id: customer.publicId, name: customer.name } : null,
    acceptGuests: mailbox.acceptGuests,
    isActive: mailbox.isActive,
    webhookUrl: `${app.env.APP_URL}/api/v1/webhooks/email/${mailbox.publicId}`,
    createdAt: iso(mailbox.createdAt),
  };
}

async function ownMailbox(db: Db, actor: Actor, publicId: string, lock = false) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  const select = db.select().from(mailboxes).where(and(eq(mailboxes.publicId, publicId), eq(mailboxes.organizationId, actor.organizationId)));
  const [row] = lock ? await select.for("update") : await select;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function listMailboxes(app: App, actor: Actor) {
  const rows = await app.db.select().from(mailboxes).where(eq(mailboxes.organizationId, actor.organizationId)).orderBy(mailboxes.address);
  return Promise.all(rows.map((m) => mailboxView(app, m)));
}

export async function createMailbox(app: App, actor: Actor, input: z.infer<typeof mailboxInput>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const [same] = await tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.address, input.address));
    if (same) throw invalid("address", "DUPLICATE");
    const [created] = await tx
      .insert(mailboxes)
      .values({ organizationId: actor.organizationId, address: input.address, customerId: await customerIdOf(tx, actor.organizationId, input.customerId), acceptGuests: input.acceptGuests ?? false, createdBy: actor.userId })
      .returning();
    await audit(tx, { actor, requestId }, { action: "mailbox.created", targetType: "mailbox", targetId: created.publicId, after: { address: created.address, acceptGuests: created.acceptGuests } });
    return created;
  });
  return { ...(await mailboxView(app, row)), secret: mailboxSecretOf(app.env.AUTH_SECRET, row.publicId, row.secretVersion) };
}

export async function updateMailbox(app: App, actor: Actor, publicId: string, input: z.infer<typeof mailboxPatch>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const mailbox = await ownMailbox(tx, actor, publicId, true);
    const set: Partial<Mailbox> = { updatedAt: app.now() };
    if (input.customerId !== undefined) set.customerId = await customerIdOf(tx, actor.organizationId, input.customerId);
    if (input.acceptGuests !== undefined) set.acceptGuests = input.acceptGuests;
    if (input.isActive !== undefined) set.isActive = input.isActive;
    const [updated] = await tx.update(mailboxes).set(set).where(eq(mailboxes.id, mailbox.id)).returning();
    await audit(tx, { actor, requestId }, {
      action: "mailbox.updated",
      targetType: "mailbox",
      targetId: mailbox.publicId,
      before: { customerId: mailbox.customerId, acceptGuests: mailbox.acceptGuests, isActive: mailbox.isActive },
      after: { customerId: updated.customerId, acceptGuests: updated.acceptGuests, isActive: updated.isActive },
    });
    return updated;
  });
  return mailboxView(app, row);
}

export async function rotateMailboxSecret(app: App, actor: Actor, publicId: string, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const mailbox = await ownMailbox(tx, actor, publicId, true);
    const [updated] = await tx
      .update(mailboxes)
      .set({ secretVersion: mailbox.secretVersion + 1, updatedAt: app.now() })
      .where(eq(mailboxes.id, mailbox.id))
      .returning();
    await audit(tx, { actor, requestId }, { action: "mailbox.secret_rotated", targetType: "mailbox", targetId: mailbox.publicId });
    return updated;
  });
  return { secret: mailboxSecretOf(app.env.AUTH_SECRET, row.publicId, row.secretVersion) };
}

// ── 관리자: 수신 기록과 재처리 ─────────────────────────────────

const STATUSES = ["received", "ticket_created", "reply_added", "held", "ignored"] as const;

async function inboundView(app: App, mail: Inbound, withBody = false) {
  const [mailbox] = await app.db.select().from(mailboxes).where(eq(mailboxes.id, mail.mailboxId));
  const [ticket] = mail.ticketId ? await app.db.select().from(tickets).where(eq(tickets.id, mail.ticketId)) : [];
  const [reviewer] = mail.reviewedBy ? await app.db.select({ name: users.name }).from(users).where(eq(users.id, mail.reviewedBy)) : [];
  return {
    id: mail.publicId,
    mailbox: { id: mailbox.publicId, address: mailbox.address },
    messageId: mail.messageId,
    from: { email: mail.fromEmail, name: mail.fromName },
    subject: mail.subject,
    status: mail.status,
    holdReason: mail.holdReason,
    authResult: mail.authResult,
    autoKind: mail.autoKind,
    ticket: ticket ? { id: ticket.publicId, number: ticketNumber(ticket.number), title: ticket.title } : null,
    attempts: mail.attempts,
    receivedAt: iso(mail.receivedAt),
    processedAt: iso(mail.processedAt),
    review: mail.reviewedAt ? { by: { name: reviewer?.name ?? "" }, at: iso(mail.reviewedAt), note: mail.reviewNote } : null,
    ...(withBody ? { body: mail.body, attachments: mail.attachments } : {}),
  };
}

export async function listInbound(app: App, actor: Actor, query: { status: string | null; mailbox: string | null; limit: number; cursor: string | null }) {
  if (query.status && !(STATUSES as readonly string[]).includes(query.status)) throw invalid("status", "NOT_ALLOWED");
  const mailbox = query.mailbox ? await ownMailbox(app.db, actor, query.mailbox) : null;
  const rows = await app.db
    .select({ row: inboundMails, cursorTime: cursorTime(inboundMails.receivedAt), cursorId: inboundMails.id })
    .from(inboundMails)
    .innerJoin(mailboxes, eq(mailboxes.id, inboundMails.mailboxId))
    .where(
      and(
        eq(mailboxes.organizationId, actor.organizationId),
        query.status ? eq(inboundMails.status, query.status as InboundStatus) : undefined,
        mailbox ? eq(inboundMails.mailboxId, mailbox.id) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, inboundMails.receivedAt, inboundMails.id),
      ),
    )
    .orderBy(desc(inboundMails.receivedAt), desc(inboundMails.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: await Promise.all(page.items.map(({ row }) => inboundView(app, row))), nextCursor: page.nextCursor };
}

async function ownInbound(db: Db, actor: Actor, publicId: string) {
  const [row] = await db
    .select({ mail: inboundMails })
    .from(inboundMails)
    .innerJoin(mailboxes, eq(mailboxes.id, inboundMails.mailboxId))
    .where(and(eq(inboundMails.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(mailboxes.organizationId, actor.organizationId)));
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row.mail;
}

export async function getInbound(app: App, actor: Actor, publicId: string) {
  return inboundView(app, await ownInbound(app.db, actor, publicId), true);
}

export const reprocessInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("retry"), reason: text(500).optional() }),
  z.strictObject({ action: z.literal("attach"), ticketId: uuid, reason: text(500) }),
  z.strictObject({ action: z.literal("create"), reason: text(500) }),
  z.strictObject({ action: z.literal("dismiss"), reason: text(500) }),
]);

export async function reprocessInbound(app: App, actor: Actor, publicId: string, input: z.infer<typeof reprocessInput>, requestId: string) {
  const own = await ownInbound(app.db, actor, publicId);
  const row = await app.db.transaction(async (tx) => {
    const found = await lockInbound(tx, own.publicId);
    if (!found) throw fail("RESOURCE_NOT_FOUND");
    const { mail, mailbox } = found;
    if (mail.status !== "held") throw fail("INVALID_TRANSITION");
    let outcome: Outcome;
    switch (input.action) {
      case "retry":
        outcome = await classify(app, tx, mailbox, mail);
        break;
      case "create":
        outcome = await classify(app, tx, mailbox, mail, true);
        break;
      case "dismiss":
        outcome = { status: "ignored", ticketId: mail.ticketId };
        break;
      case "attach": {
        const [ticket] = await tx
          .select()
          .from(tickets)
          .where(and(eq(tickets.publicId, input.ticketId), eq(tickets.organizationId, mailbox.organizationId)))
          .for("update");
        if (!ticket) throw invalid("ticketId", "NOT_ALLOWED");
        if (ticket.status === "closed") throw fail("TICKET_CLOSED");
        // 발신 도메인이 확인된 메일만 그 주소의 계정을 작성자로 적는다. 아니면 작성자 없는 이메일 답변으로 붙인다.
        const sender = mail.authResult === "pass" ? await userByEmail(tx, mailbox.organizationId, mail.fromEmail) : null;
        const message = await addEmailReply(app, tx, ticket, sender && !["admin", "agent"].includes(sender.role) ? sender.id : null, mail.body || "(본문 없음)");
        outcome = { status: "reply_added", ticketId: ticket.id, ticketMessageId: message.id };
        break;
      }
    }
    // 다시 보류되면 알림은 이미 보냈으므로 결과만 남긴다.
    const [updated] = await tx
      .update(inboundMails)
      .set({
        status: outcome.status,
        holdReason: outcome.holdReason ?? null,
        ticketId: outcome.ticketId ?? mail.ticketId,
        ticketMessageId: outcome.ticketMessageId ?? null,
        attempts: mail.attempts + 1,
        processedAt: app.now(),
        reviewedBy: actor.userId,
        reviewedAt: app.now(),
        reviewNote: input.reason ?? null,
      })
      .where(eq(inboundMails.id, mail.id))
      .returning();
    await audit(tx, { actor, requestId }, {
      action: `inbound_mail.${input.action}`,
      targetType: "inbound_mail",
      targetId: mail.publicId,
      before: { status: mail.status, holdReason: mail.holdReason },
      after: { status: updated.status, holdReason: updated.holdReason },
      reason: input.reason ?? null,
    });
    return updated;
  });
  return inboundView(app, row);
}

/** 운영 점검(16.2)에 쓰는 보류 건수와 최근 항목. */
export async function heldInbound(app: App, organizationId: number, limit: number) {
  const where = and(eq(mailboxes.organizationId, organizationId), eq(inboundMails.status, "held"));
  const [held] = await app.db.select({ n: count() }).from(inboundMails).innerJoin(mailboxes, eq(mailboxes.id, inboundMails.mailboxId)).where(where);
  const rows = await app.db
    .select({ mail: inboundMails })
    .from(inboundMails)
    .innerJoin(mailboxes, eq(mailboxes.id, inboundMails.mailboxId))
    .where(where)
    .orderBy(desc(inboundMails.id))
    .limit(limit);
  return { held: held.n, items: await Promise.all(rows.map(({ mail }) => inboundView(app, mail))) };
}
