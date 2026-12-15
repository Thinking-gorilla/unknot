import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { workChannelMessages, workChannels, type ChannelEvent } from "../db/schema";
import type { Db } from "./accounts";

export async function publishWorkChannelEvent(
  db: Db,
  event: {
    kind: ChannelEvent;
    organizationId: number;
    teamId: number | null;
    projectIds: number[];
    projectPaths?: Record<number, string>;
    ticketId: number | null;
    body: string;
    sourcePath: string;
    dedupeKey?: string;
    at: Date;
  },
) {
  const channels = await db.select({ id: workChannels.id, projectId: workChannels.projectId }).from(workChannels).where(and(
    eq(workChannels.organizationId, event.organizationId),
    isNull(workChannels.archivedAt),
    sql`${event.kind} = any(${workChannels.events})`,
    or(isNull(workChannels.teamId), event.teamId === null ? undefined : eq(workChannels.teamId, event.teamId)),
    or(isNull(workChannels.projectId), inArray(workChannels.projectId, event.projectIds)),
  ));
  if (!channels.length) return;
  await db.insert(workChannelMessages).values(channels.map((channel) => ({
    organizationId: event.organizationId,
    channelId: channel.id,
    ticketId: event.ticketId,
    event: event.kind,
    body: event.body,
    sourcePath: (channel.projectId && event.projectPaths?.[channel.projectId]) || Object.values(event.projectPaths ?? {})[0] || event.sourcePath,
    dedupeKey: event.dedupeKey,
    createdAt: event.at,
  }))).onConflictDoNothing();
}
