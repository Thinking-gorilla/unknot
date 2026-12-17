import { and, asc, desc, eq, exists, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { directConversations as conversations, directMessages as messages, directParticipants as participants, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { limitOf, uuid } from "../http/input";
import type { Db } from "./accounts";
import { publishStaffEvent } from "./staff-events";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";

export const conversationInput = z.strictObject({ recipients: z.array(uuid).min(1).max(19) });
export const directMessageInput = z.strictObject({
  clientId: uuid,
  body: z.string().trim().min(1).max(4000).refine((value) => !value.includes("\0")),
});
export const directReadInput = z.strictObject({ messageId: uuid });

function publicId(value: string) {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw fail("RESOURCE_NOT_FOUND");
  return parsed.data;
}

const activeColleagues = (actor: Actor) => and(
  eq(users.organizationId, actor.organizationId), eq(users.status, "active"), eq(users.isServiceAccount, false),
  inArray(users.role, ["admin", "agent"]), ne(users.id, actor.userId),
);

export async function directPeople(app: App, actor: Actor, query: URLSearchParams) {
  const name = (query.get("q") ?? "").trim().slice(0, 100);
  const items = await app.db.select({ id: users.publicId, name: users.name }).from(users).where(and(
    activeColleagues(actor), name ? sql`strpos(lower(${users.name}), lower(${name})) > 0` : undefined,
  )).orderBy(asc(users.name), asc(users.id)).limit(30);
  return { items };
}

async function findConversation(db: Db, actor: Actor, id: string, lock = false) {
  const query = db.select().from(conversations).where(and(
    eq(conversations.publicId, publicId(id)), eq(conversations.organizationId, actor.organizationId),
    exists(db.select({ userId: participants.userId }).from(participants).where(and(
      eq(participants.conversationId, conversations.id), eq(participants.userId, actor.userId),
    ))),
  ));
  const [conversation] = lock ? await query.for("update") : await query;
  if (!conversation) throw fail("RESOURCE_NOT_FOUND");
  return conversation;
}

async function conversationPeople(db: Db, conversationIds: number[]) {
  if (!conversationIds.length) return [];
  return db.select({
    conversationId: participants.conversationId, userId: participants.userId, lastRead: participants.lastReadMessageId, readAt: messages.createdAt,
    id: users.publicId, name: users.name,
  }).from(participants).innerJoin(users, eq(users.id, participants.userId))
    .leftJoin(messages, eq(messages.id, participants.lastReadMessageId)).where(
    inArray(participants.conversationId, conversationIds),
  ).orderBy(asc(users.name), asc(users.id));
}

export async function createDirectConversation(app: App, actor: Actor, body: z.infer<typeof conversationInput>) {
  return app.db.transaction(async (tx) => {
    const ids = [...new Set(body.recipients)];
    const recipients = await tx.select({ id: users.id }).from(users).where(and(activeColleagues(actor), inArray(users.publicId, ids))).for("share");
    if (ids.length !== recipients.length) throw invalid("recipients", "NOT_ALLOWED");
    const userIds = [actor.userId, ...recipients.map((recipient) => recipient.id)].sort((a, b) => a - b);
    const scopedKey = userIds.join(",");
    const at = app.now();
    const [created] = await tx.insert(conversations).values({
      organizationId: actor.organizationId, participantKey: scopedKey, createdAt: at, updatedAt: at,
    }).onConflictDoNothing({ target: [conversations.organizationId, conversations.participantKey] }).returning();
    if (!created) {
      const [existing] = await tx.select({ id: conversations.publicId }).from(conversations).where(and(
        eq(conversations.organizationId, actor.organizationId), eq(conversations.participantKey, scopedKey),
      ));
      return { id: existing.id };
    }
    await tx.insert(participants).values(userIds.map((userId) => ({ conversationId: created.id, organizationId: actor.organizationId, userId })));
    await publishStaffEvent(tx, actor.organizationId, userIds, "change");
    return { id: created.publicId };
  });
}

function unreadFor(actor: Actor) {
  return and(ne(messages.authorId, actor.userId), sql`${messages.id} > coalesce(${participants.lastReadMessageId}, 0)`);
}

export async function directUnreadCount(app: App, actor: Actor) {
  const [result] = await app.db.select({ unreadCount: sql<number>`count(*)::int` }).from(participants)
    .innerJoin(messages, eq(messages.conversationId, participants.conversationId)).where(and(
      eq(participants.userId, actor.userId), eq(participants.organizationId, actor.organizationId), unreadFor(actor),
    ));
  return result;
}

export async function listDirectConversations(app: App, actor: Actor, query: URLSearchParams) {
  const db = app.db;
  const limit = limitOf(query);
  const rows = await db.select({
    id: conversations.publicId, cursorId: conversations.id, cursorTime: cursorTime(conversations.updatedAt), updatedAt: conversations.updatedAt,
    unreadCount: sql<number>`(select count(*)::int from ${messages}
      where ${messages.conversationId} = ${conversations.id} and ${unreadFor(actor)})`,
  }).from(participants).innerJoin(conversations, eq(conversations.id, participants.conversationId)).where(and(
    eq(participants.userId, actor.userId), eq(participants.organizationId, actor.organizationId),
    afterCursor(app.env.AUTH_SECRET, query.get("cursor"), conversations.updatedAt, conversations.id),
  )).orderBy(desc(conversations.updatedAt), desc(conversations.id)).limit(limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, limit);
  const memberRows = await conversationPeople(db, page.items.map(({ cursorId }) => cursorId));
  return {
    items: page.items.map(({ id, cursorId, unreadCount, updatedAt }) => ({
      id, unreadCount, updatedAt: iso(updatedAt),
      people: memberRows.filter((member) => member.conversationId === cursorId && member.userId !== actor.userId).map(({ id: memberId, name }) => ({ id: memberId, name })),
    })),
    nextCursor: page.nextCursor,
  };
}

export async function directTimeline(app: App, actor: Actor, id: string, query: URLSearchParams) {
  const db = app.db;
  const conversation = await findConversation(db, actor, id);
  const limit = limitOf(query);
  const phrase = (query.get("q") ?? "").trim().slice(0, 150);
  const [people, rows] = await Promise.all([
    conversationPeople(db, [conversation.id]),
    db.select({
      id: messages.publicId, authorId: messages.authorId, body: messages.body, createdAt: messages.createdAt,
      cursorId: messages.id, cursorTime: cursorTime(messages.createdAt),
    }).from(messages).where(and(
      eq(messages.conversationId, conversation.id),
      phrase ? sql`strpos(lower(${messages.body}), lower(${phrase})) > 0` : undefined,
      afterCursor(app.env.AUTH_SECRET, query.get("cursor"), messages.createdAt, messages.id),
    )).orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit + 1),
  ]);
  const page = pageOf(app.env.AUTH_SECRET, rows, limit);
  return {
    people: people.filter((person) => person.userId !== actor.userId).map(({ id: publicId, name, readAt }) => ({ id: publicId, name, readAt: iso(readAt) })),
    items: page.items.map(({ id, authorId, body, createdAt, cursorId }) => ({
      id, author: people.find((person) => person.userId === authorId)?.name ?? "담당자",
      own: actor.userId === authorId, body, createdAt: createdAt.toISOString(),
      readBy: people.filter((member) => member.userId !== authorId && (member.lastRead ?? 0) >= cursorId).map((member) => member.name),
    })),
    nextCursor: page.nextCursor,
  };
}

export async function sendDirectMessage(app: App, actor: Actor, id: string, input: z.infer<typeof directMessageInput>) {
  return app.db.transaction(async (tx) => {
    // Serialize writers in a conversation so the read watermark advances in commit order.
    const conversation = await findConversation(tx, actor, id, true);
    const [replay] = await tx.select({ body: messages.body, id: messages.publicId }).from(messages).where(and(
      eq(messages.conversationId, conversation.id), eq(messages.authorId, actor.userId), eq(messages.clientId, input.clientId),
    ));
    if (replay) {
      if (replay.body !== input.body) throw fail("IDEMPOTENCY_CONFLICT");
      return { id: replay.id };
    }
    const now = app.now();
    const at = new Date(Math.max(now.getTime(), conversation.updatedAt.getTime() + 1));
    const [message] = await tx.insert(messages).values({
      conversationId: conversation.id, authorId: actor.userId, clientId: input.clientId, body: input.body, createdAt: at,
    }).returning({ id: messages.publicId });
    await tx.update(conversations).set({ updatedAt: at }).where(eq(conversations.id, conversation.id));
    const members = await conversationPeople(tx, [conversation.id]);
    await publishStaffEvent(tx, actor.organizationId, members.map((member) => member.userId), "change");
    return message;
  });
}

export async function readDirectConversation(app: App, actor: Actor, id: string, input: z.infer<typeof directReadInput>) {
  await app.db.transaction(async (tx) => {
    const conversation = await findConversation(tx, actor, id);
    const [message] = await tx.select({ id: messages.id }).from(messages).where(and(
      eq(messages.conversationId, conversation.id), eq(messages.publicId, input.messageId),
    ));
    if (!message) throw fail("RESOURCE_NOT_FOUND");
    const [read] = await tx.update(participants).set({ lastReadMessageId: message.id }).where(and(
      eq(participants.conversationId, conversation.id), eq(participants.userId, actor.userId),
      sql`coalesce(${participants.lastReadMessageId}, 0) < ${message.id}`,
    )).returning({ id: participants.userId });
    if (!read) return;
    const members = await conversationPeople(tx, [conversation.id]);
    await publishStaffEvent(tx, actor.organizationId, members.map((member) => member.userId), "change");
  });
}
