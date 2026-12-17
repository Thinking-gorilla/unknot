import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { notifications, notificationSettings, tasks, tickets, type NotificationKind } from "../db/schema";
import { fail } from "../http/errors";
import { uuid } from "../http/input";
import { STAFF_KINDS } from "./notify";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { ticketScope } from "./scope";

export const readInput = z.union([
  z.strictObject({ ids: z.array(uuid).min(1).max(200) }),
  z.strictObject({ all: z.literal(true) }),
]);
export const settingsInput = z.strictObject({
  items: z.array(z.strictObject({ kind: z.enum(STAFF_KINDS as [NotificationKind, ...NotificationKind[]]), email: z.boolean() })).max(20),
});

export async function listNotifications(app: App, actor: Actor, query: { unread: boolean; limit: number; cursor: string | null; intakeSince?: string }) {
  if (query.intakeSince && !isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const intake = query.intakeSince ? and(
    await ticketScope(app.db, actor),
    sql`${notifications.detail}->>'intakeChannel' is not null`,
    sql`${notifications.createdAt} >= ${query.intakeSince}::timestamptz`,
  ) : undefined;
  const [unread] = await app.db
    .select({
      n: sql<number>`count(*)::int`,
      checkedAt: sql<string>`to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(notifications)
    .where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt)));
  const rows = await app.db
    .select({
      n: notifications,
      ticket: { id: tickets.publicId, number: tickets.number },
      task: { id: tasks.publicId, title: tasks.title },
      cursorTime: cursorTime(notifications.createdAt),
      cursorId: notifications.id,
    })
    .from(notifications)
    .leftJoin(tickets, eq(tickets.id, notifications.ticketId))
    .leftJoin(tasks, eq(tasks.id, notifications.taskId))
    .where(
      and(
        eq(notifications.userId, actor.userId),
        intake,
        query.unread ? isNull(notifications.readAt) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, notifications.createdAt, notifications.id),
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return {
    items: page.items.map(({ n, ticket, task }) => ({
      id: n.publicId,
      kind: n.kind,
      ticket: ticket?.id ? { id: ticket.id, number: `TKT-${ticket.number}` } : null,
      task: task?.id ? task : null,
      detail: n.detail,
      createdAt: iso(n.createdAt),
      readAt: iso(n.readAt),
    })),
    unreadCount: unread.n,
    nextCursor: page.nextCursor,
    checkedAt: unread.checkedAt,
  };
}

export async function markRead(app: App, actor: Actor, input: z.infer<typeof readInput>) {
  await app.db
    .update(notifications)
    .set({ readAt: app.now() })
    .where(
      and(
        eq(notifications.userId, actor.userId),
        isNull(notifications.readAt),
        "ids" in input ? inArray(notifications.publicId, input.ids) : undefined,
      ),
    );
}

export async function getSettings(app: App, actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const rows = await app.db.select().from(notificationSettings).where(eq(notificationSettings.userId, actor.userId));
  return { items: STAFF_KINDS.map((kind) => ({ kind, email: rows.find((r) => r.kind === kind)?.email ?? true })) };
}

export async function saveSettings(app: App, actor: Actor, input: z.infer<typeof settingsInput>) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  for (const item of input.items) {
    await app.db
      .insert(notificationSettings)
      .values({ userId: actor.userId, kind: item.kind, email: item.email })
      .onConflictDoUpdate({ target: [notificationSettings.userId, notificationSettings.kind], set: { email: item.email, updatedAt: app.now() } });
  }
  return getSettings(app, actor);
}
