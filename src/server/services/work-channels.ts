import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { WORK_CHANNEL_MODES } from "@/lib/work-channels";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import {
  CHANNEL_EVENTS, agentCustomerAccess, projects, projectMembers, teams, teamMembers, tickets, users,
  workChannels, workChannelMessages as messages, workChannelMentions as mentions,
  workChannelReceipts as receipts, workChannelSubscriptions as subscriptions,
} from "../db/schema";
import { fail, invalid } from "../http/errors";
import { bodyText, limitOf, text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { ticketScope } from "./scope";

type Channel = typeof workChannels.$inferSelect;
const events = z.array(z.enum(CHANNEL_EVENTS)).max(CHANNEL_EVENTS.length).transform((items) => [...new Set(items)]);
const editable = { name: text(60), description: z.string().trim().max(400), events };
export const channelInput = z.strictObject({ ...editable, teamId: uuid.optional(), projectId: uuid.optional() })
  .refine((value) => !(value.teamId && value.projectId), { path: ["projectId"], params: { code: "NOT_ALLOWED" } });
export const channelUpdate = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("edit"), ...editable }),
  z.strictObject({ action: z.literal("archive") }),
  z.strictObject({ action: z.literal("subscribe"), mode: z.enum(Object.keys(WORK_CHANNEL_MODES) as Array<keyof typeof WORK_CHANNEL_MODES>), events }),
]);
export const messageInput = z.strictObject({ body: bodyText(4000), parentId: uuid.optional(), mentions: z.array(uuid).max(20).default([]) });
export const messageUpdate = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), ids: z.array(uuid).min(1).max(100) }),
  z.strictObject({ action: z.literal("acknowledge"), id: uuid, active: z.boolean() }),
  z.strictObject({ action: z.literal("pin"), id: uuid, active: z.boolean() }),
]);

function membership(teamId: AnyColumn | number | null, projectId: AnyColumn | number | null, userId: AnyColumn | number) {
  return sql`(${teamId}::bigint IS NULL OR EXISTS (SELECT 1 FROM ${teamMembers}
    WHERE ${teamMembers.teamId} = ${teamId} AND ${teamMembers.userId} = ${userId}))
    AND (${projectId}::bigint IS NULL OR EXISTS (SELECT 1 FROM ${projectMembers}
    WHERE ${projectMembers.projectId} = ${projectId} AND ${projectMembers.userId} = ${userId}))`;
}

function channelScope(actor: Actor) {
  return and(eq(workChannels.organizationId, actor.organizationId), isNull(workChannels.archivedAt),
    actor.role === "admin" ? undefined : membership(workChannels.teamId, workChannels.projectId, actor.userId));
}

async function findChannel(db: Db, actor: Actor, id: string, lock = false) {
  const query = db.select().from(workChannels).where(and(eq(workChannels.publicId, publicId(id)), channelScope(actor)));
  const [channel] = lock ? await query.for("share") : await query;
  if (!channel) throw fail("RESOURCE_NOT_FOUND");
  return channel;
}

function publicId(id: string) {
  const result = uuid.safeParse(id);
  if (!result.success) throw fail("RESOURCE_NOT_FOUND");
  return result.data;
}

async function messageScope(db: Db, actor: Actor) {
  const allowed = await ticketScope(db, actor);
  return and(
    or(isNull(messages.ticketId), exists(db.select({ id: tickets.id }).from(tickets).where(and(allowed, eq(tickets.id, messages.ticketId))))),
    actor.role === "admin" ? undefined : sql`NOT EXISTS (
      SELECT 1 FROM work_channel_messages AS root_message
      WHERE root_message.id = coalesce(${messages.parentId}, ${messages.id}) AND root_message.event = 'mail_held'
    )`,
  )!;
}

const subscribed = (actor: Actor, item: Record<"id" | "authorId" | "createdAt" | "event", AnyColumn>) => sql<boolean>`
  ${item.authorId} IS DISTINCT FROM ${actor.userId}
  AND ( ${subscriptions.since} IS NULL OR ${item.createdAt} >= ${subscriptions.since})
  AND coalesce(${subscriptions.mode}, 'mentions') <> 'muted'
  AND (
    EXISTS (SELECT 1 FROM ${mentions} WHERE ${mentions.messageId} = ${item.id} AND ${mentions.userId} = ${actor.userId})
    OR ${subscriptions.mode} = 'all'
    OR (${subscriptions.mode} = 'selected' AND ${item.event} = any(${subscriptions.events}))
  )
  AND NOT EXISTS (SELECT 1 FROM ${receipts} WHERE ${receipts.messageId} = ${item.id}
    AND ${receipts.userId} = ${actor.userId} AND ${receipts.readAt} IS NOT NULL)
`;

const joinsSubscription = (actor: Actor) => and(eq(subscriptions.channelId, messages.channelId), eq(subscriptions.userId, actor.userId));

export async function listWorkChannels(app: App, actor: Actor, summary = false) {
  const db = app.db;
  const counts = db.select({ channelId: messages.channelId, unread: sql<number>`count(*)::int`.as("unread") })
    .from(messages).innerJoin(workChannels, eq(workChannels.id, messages.channelId))
    .leftJoin(subscriptions, joinsSubscription(actor))
    .where(and(channelScope(actor), await messageScope(db, actor), subscribed(actor, messages)))
    .groupBy(messages.channelId).as("channel_unreads");
  if (summary) {
    const [result] = await db.select({ unreadCount: sql<number>`coalesce(sum(${counts.unread}), 0)::int` }).from(counts);
    return result;
  }
  const rows = await db.select({
    channel: workChannels, team: { id: teams.publicId, name: teams.name }, project: { id: projects.publicId, name: projects.name },
    mode: subscriptions.mode, events: subscriptions.events, unread: counts.unread,
  }).from(workChannels)
    .leftJoin(teams, eq(teams.id, workChannels.teamId))
    .leftJoin(projects, eq(projects.id, workChannels.projectId))
    .leftJoin(subscriptions, and(eq(subscriptions.channelId, workChannels.id), eq(subscriptions.userId, actor.userId)))
    .leftJoin(counts, eq(counts.channelId, workChannels.id))
    .where(channelScope(actor)).orderBy(asc(workChannels.name));
  return {
    items: rows.map(({ channel, team, project, mode, events, unread }) => ({
      id: channel.publicId, name: channel.name, description: channel.description, team, project, events: channel.events,
      subscription: { mode: mode ?? "mentions", events: events ?? [] }, unreadCount: unread ?? 0,
    })),
    unreadCount: rows.reduce((total, row) => total + (row.unread ?? 0), 0),
    canManage: actor.role === "admin",
  };
}

export async function workChannelOptions(db: Db, actor: Actor) {
  if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  const scope = actor.organizationId;
  const [teamItems, projectItems] = await Promise.all([
    db.select({ id: teams.publicId, name: teams.name }).from(teams).where(and(eq(teams.organizationId, scope), eq(teams.isActive, true))).orderBy(asc(teams.name)),
    db.select({ id: projects.publicId, name: projects.name }).from(projects).where(and(eq(projects.organizationId, scope), eq(projects.isActive, true))).orderBy(asc(projects.name)),
  ]);
  return { teams: teamItems, projects: projectItems };
}

export async function createWorkChannel(app: App, actor: Actor, body: z.infer<typeof channelInput>, requestId: string) {
  if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  return app.db.transaction(async (tx) => {
    const [team] = body.teamId ? await tx.select({ id: teams.id }).from(teams)
      .where(and(eq(teams.publicId, body.teamId), eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true))) : [];
    const [project] = body.projectId ? await tx.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.publicId, body.projectId), eq(projects.organizationId, actor.organizationId), eq(projects.isActive, true))) : [];
    if (body.teamId && !team) throw invalid("teamId", "NOT_ALLOWED");
    if (body.projectId && !project) throw invalid("projectId", "NOT_ALLOWED");
    const [channel] = await tx.insert(workChannels).values({
      name: body.name, description: body.description, events: body.events, organizationId: actor.organizationId,
      teamId: team?.id, projectId: project?.id,
    }).onConflictDoNothing().returning();
    if (!channel) throw invalid("name", "DUPLICATE");
    await audit(tx, { actor, requestId }, { action: "work_channel.created", targetType: "work_channel", targetId: channel.publicId, after: { name: channel.name } });
    return { id: channel.publicId };
  });
}

export async function updateWorkChannel(app: App, actor: Actor, id: string, body: z.infer<typeof channelUpdate>, requestId: string) {
  if (body.action !== "subscribe" && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  await app.db.transaction(async (tx) => {
    if (body.action === "subscribe") {
      const channel = await findChannel(tx, actor, id, true);
      if (body.mode === "selected" && (!body.events.length || body.events.some((event) => !channel.events.includes(event)))) {
        throw invalid("events", "NOT_ALLOWED");
      }
      const values = { mode: body.mode, events: body.mode === "selected" ? body.events : [], since: app.now() };
      await tx.insert(subscriptions).values({ channelId: channel.id, userId: actor.userId, ...values }).onConflictDoUpdate({
        target: [subscriptions.channelId, subscriptions.userId],
        set: values,
        setWhere: sql`(${subscriptions.mode}, ${subscriptions.events}) IS DISTINCT FROM (${values.mode}::text, ARRAY[${sql.join(values.events.map((event) => sql`${event}`), sql`, `)}]::text[])`,
      });
      return;
    }
    const where = and(eq(workChannels.publicId, publicId(id)), channelScope(actor));
    const [channel] = await tx.select().from(workChannels).where(where).for("update");
    if (!channel) throw fail("RESOURCE_NOT_FOUND");
    if (body.action === "edit") {
      const [duplicate] = await tx.select({ id: workChannels.id }).from(workChannels).where(and(
        eq(workChannels.organizationId, actor.organizationId), isNull(workChannels.archivedAt),
        sql`lower(${workChannels.name}) = lower(${body.name}) AND ${workChannels.id} <> ${channel.id}`,
      ));
      if (duplicate) throw invalid("name", "DUPLICATE");
    }
    const set = body.action === "archive" ? { archivedAt: app.now() } : { name: body.name, description: body.description, events: body.events };
    await tx.update(workChannels).set(set).where(eq(workChannels.id, channel.id));
    await audit(tx, { actor, requestId }, { action: `work_channel.${body.action}`, targetType: "work_channel", targetId: id, after: set });
  }).catch((error: unknown) => {
    if ((error as { cause?: { constraint?: string } })?.cause?.constraint === "work_channels_name_key") throw invalid("name", "DUPLICATE");
    throw error;
  });
}

async function visibleRoot(db: Db, actor: Actor, channel: Channel, id: string) {
  const [root] = await db.select().from(messages).where(and(
    eq(messages.channelId, channel.id), eq(messages.publicId, publicId(id)), isNull(messages.parentId), await messageScope(db, actor),
  ));
  if (!root) throw fail("RESOURCE_NOT_FOUND");
  return root;
}

function eligiblePeople(db: Db, channel: Channel, root?: typeof messages.$inferSelect) {
  return db.select({ id: users.publicId, userId: users.id, name: users.name }).from(users).where(and(
    eq(users.organizationId, channel.organizationId), eq(users.status, "active"), eq(users.isServiceAccount, false),
    inArray(users.role, ["admin", "agent"]),
    or(eq(users.role, "admin"), and(
      root?.event === "mail_held" ? sql`false` : membership(channel.teamId, channel.projectId, users.id),
      root?.ticketId ? exists(db.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, root.ticketId), or(
        eq(users.allCustomers, true), isNull(tickets.customerId),
        sql`EXISTS (SELECT 1 FROM ${agentCustomerAccess} WHERE ${agentCustomerAccess.userId} = ${users.id}
          AND ${agentCustomerAccess.customerId} = ${tickets.customerId})`,
      )))) : undefined,
    )),
  ));
}

export async function workChannelPeople(app: App, actor: Actor, id: string, query: URLSearchParams) {
  const channel = await findChannel(app.db, actor, id);
  const parentId = query.get("parent");
  const root = parentId ? await visibleRoot(app.db, actor, channel, parentId) : undefined;
  const people = eligiblePeople(app.db, channel, root).as("eligible_people");
  const name = (query.get("q") ?? "").trim().slice(0, 50);
  const rows = await app.db.select({ id: people.id, name: people.name }).from(people)
    .where(and(sql`${people.userId} <> ${actor.userId}`, name ? sql`strpos(lower(${people.name}), lower(${name})) > 0` : undefined))
    .orderBy(asc(people.name)).limit(30);
  return { items: rows };
}

export async function postWorkChannelMessage(app: App, actor: Actor, id: string, body: z.infer<typeof messageInput>) {
  return app.db.transaction(async (tx) => {
    const channel = await findChannel(tx, actor, id, true);
    const root = body.parentId ? await visibleRoot(tx, actor, channel, body.parentId) : undefined;
    const ids = [...new Set(body.mentions)];
    const people = eligiblePeople(tx, channel, root).as("eligible_people");
    const targets = !ids.length ? [] : await tx.select({ id: people.userId }).from(people)
      .where(and(inArray(people.id, ids), sql`${people.userId} <> ${actor.userId}`));
    if (targets.length !== ids.length) throw invalid("mentions", "NOT_ALLOWED");
    const [message] = await tx.insert(messages).values({
      organizationId: channel.organizationId, channelId: channel.id, parentId: root?.id,
      authorId: actor.userId, ticketId: root?.ticketId, body: body.body.trim(), createdAt: app.now(),
    }).returning({ id: messages.id, publicId: messages.publicId });
    if (targets.length) await tx.insert(mentions).values(targets.map((target) => ({ messageId: message.id, userId: target.id })));
    return { id: message.publicId };
  });
}

export async function workChannelTimeline(app: App, actor: Actor, id: string, query: URLSearchParams) {
  const db = app.db;
  const channel = await findChannel(db, actor, id);
  const parentId = query.get("parent");
  const root = parentId ? await visibleRoot(db, actor, channel, parentId) : null;
  const q = (query.get("q") ?? "").trim().slice(0, 150);
  const pinned = query.get("pinned") === "true";
  const unreadOnly = query.get("unread") === "true";
  const limit = limitOf(query);
  const replies = alias(messages, "thread_replies");
  const thread = and(eq(replies.channelId, channel.id), eq(replies.parentId, messages.id));
  const matchingReply = (clause: ReturnType<typeof sql>) => exists(db.select({ id: replies.id }).from(replies).where(and(thread, clause)));
  const match = (column: AnyColumn) => sql`strpos(lower(${column}), lower(${q})) > 0`;
  const replyUnread = subscribed(actor, replies);
  const rootUnread = subscribed(actor, messages);
  const rows = await db.select({
    message: messages, author: users.name,
    unread: sql<boolean>`coalesce(${rootUnread}, false)`,
    unreadReplies: sql<number>`(SELECT count(*)::int FROM ${messages} AS "thread_replies" WHERE ${thread} AND ${replyUnread})`,
    replyCount: sql<number>`(SELECT count(*)::int FROM ${messages} AS "thread_replies" WHERE ${thread})`,
    cursorId: messages.id, cursorTime: cursorTime(messages.createdAt),
  }).from(messages).leftJoin(users, eq(users.id, messages.authorId))
    .leftJoin(subscriptions, joinsSubscription(actor))
    .where(and(
      eq(messages.channelId, channel.id), await messageScope(db, actor),
      root ? eq(messages.parentId, root.id) : isNull(messages.parentId),
      q && !root ? or(match(messages.body), matchingReply(match(replies.body))) : undefined,
      pinned && !root ? isNotNull(messages.pinnedAt) : undefined,
      unreadOnly && !root ? or(rootUnread, matchingReply(replyUnread)) : undefined,
      afterCursor(app.env.AUTH_SECRET, query.get("cursor"), messages.createdAt, messages.id),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, limit);
  const ids = page.items.map(({ message }) => message.id);
  const [mentioned, acknowledged] = ids.length ? await Promise.all([
    db.select({ id: mentions.messageId, name: users.name }).from(mentions)
      .innerJoin(users, eq(mentions.userId, users.id)).where(inArray(mentions.messageId, ids)).orderBy(asc(users.name)),
    db.select({ id: receipts.messageId, userId: users.id, name: users.name }).from(receipts)
      .innerJoin(users, eq(receipts.userId, users.id)).where(and(inArray(receipts.messageId, ids), isNotNull(receipts.acknowledgedAt)))
      .orderBy(asc(users.name)),
  ]) : [[], []];
  return {
    items: page.items.map(({ message, author, unread, unreadReplies, replyCount }) => ({
      id: message.publicId, body: message.body, event: message.event, author,
      createdAt: message.createdAt.toISOString(), sourcePath: message.sourcePath, pinnedAt: iso(message.pinnedAt),
      unread, unreadReplies, replyCount,
      mentions: mentioned.filter((person) => person.id === message.id).map((person) => person.name),
      acknowledged: acknowledged.some((person) => person.id === message.id && person.userId === actor.userId),
      acknowledgers: acknowledged.filter((person) => person.id === message.id).map((person) => person.name),
    })),
    nextCursor: page.nextCursor,
  };
}

export async function updateWorkChannelMessage(app: App, actor: Actor, id: string, body: z.infer<typeof messageUpdate>) {
  if (body.action === "pin" && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  await app.db.transaction(async (tx) => {
    const channel = await findChannel(tx, actor, id, true);
    const now = app.now();
    if (body.action === "read") {
      const ids = [...new Set(body.ids)];
      const viewed = await tx.select({ id: messages.id }).from(messages).where(and(
        eq(messages.channelId, channel.id), inArray(messages.publicId, ids), await messageScope(tx, actor),
      ));
      if (viewed.length !== ids.length) throw fail("RESOURCE_NOT_FOUND");
      await tx.insert(receipts).values(viewed.map((message) => ({ messageId: message.id, userId: actor.userId, readAt: now })))
        .onConflictDoUpdate({ target: [receipts.messageId, receipts.userId], set: { readAt: now } });
      return;
    }
    const root = await visibleRoot(tx, actor, channel, body.id);
    if (body.action === "pin") {
      await tx.update(messages).set({ pinnedAt: body.active ? now : null }).where(eq(messages.id, root.id));
      return;
    }
    const acknowledgedAt = body.active ? now : null;
    const values = { messageId: root.id, userId: actor.userId, readAt: now, acknowledgedAt };
    await tx.insert(receipts).values(values).onConflictDoUpdate({
      target: [receipts.messageId, receipts.userId], set: { readAt: now, acknowledgedAt },
    });
  });
}
