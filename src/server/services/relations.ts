import { and, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { customers, githubTransfers, ticketEvents, ticketRelations, tickets } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { iso } from "./paging";
import { ticketScope } from "./scope";
import { findVisible, ticketNumber } from "./ticket-core";

/** 관련·중복 관계(코드·상태 정의서 18.1, API 명세 22.1). */

export const relationInput = z.strictObject({ kind: z.enum(["related", "duplicate"]), targetId: uuid });
const PENDING = ["queued", "in_progress", "needs_review"] as const;

type Ticket = typeof tickets.$inferSelect;

/** 이 티켓의 대표(중복이면). 이관 경로가 대표로 안내할 때 쓴다. */
export async function primaryOf(db: Db, ticketId: number) {
  const [row] = await db
    .select({ id: tickets.id, number: tickets.number })
    .from(ticketRelations)
    .innerJoin(tickets, eq(tickets.id, ticketRelations.targetTicketId))
    .where(and(eq(ticketRelations.ticketId, ticketId), eq(ticketRelations.kind, "duplicate")));
  return row ?? null;
}

/** 중복 티켓의 새 이관은 대표로 안내한다(18.1). */
export async function assertNotDuplicate(db: Db, ticketId: number) {
  const primary = await primaryOf(db, ticketId);
  if (primary) throw fail("USE_PRIMARY_TICKET");
}

function assertStaff(actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
}

async function relationsView(app: App, actor: Actor, ticket: Ticket) {
  const rows = await app.db
    .select()
    .from(ticketRelations)
    .where(or(eq(ticketRelations.ticketId, ticket.id), eq(ticketRelations.targetTicketId, ticket.id)));
  const otherIds = rows.map((r) => (r.ticketId === ticket.id ? r.targetTicketId : r.ticketId));
  const visible = otherIds.length
    ? await app.db
        .select({ ticket: tickets, customerName: customers.name })
        .from(tickets)
        .leftJoin(customers, eq(customers.id, tickets.customerId))
        .where(and(inArray(tickets.id, otherIds), await ticketScope(app.db, actor)))
    : [];
  const byId = new Map(visible.map((v) => [v.ticket.id, v]));
  let hidden = 0;
  let primary: unknown = null;
  const duplicates: unknown[] = [];
  const related: unknown[] = [];
  for (const r of rows) {
    const otherId = r.ticketId === ticket.id ? r.targetTicketId : r.ticketId;
    const other = byId.get(otherId);
    if (!other) {
      hidden++;
      continue;
    }
    const item = {
      relationId: r.publicId,
      ticket: {
        id: other.ticket.publicId,
        number: ticketNumber(other.ticket.number),
        title: other.ticket.title,
        status: other.ticket.status,
        customer: other.customerName ? { name: other.customerName } : null,
      },
      createdAt: iso(r.createdAt),
    };
    if (r.kind === "related") related.push(item);
    else if (r.ticketId === ticket.id) primary = item;
    else duplicates.push(item);
  }
  return { primary, duplicates, related, hidden };
}

export async function listRelations(app: App, actor: Actor, ticketPublicId: string) {
  assertStaff(actor);
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  return relationsView(app, actor, await findVisible(app, actor, eq(tickets.publicId, ticketPublicId)));
}

export async function addRelation(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof relationInput>, requestId: string) {
  assertStaff(actor);
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await app.db.transaction(async (tx) => {
    // 두 티켓을 같은 순서로 잠가 동시에 반대 방향 관계를 만드는 경우를 줄인다.
    const source = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId), tx, true);
    if (input.targetId === ticketPublicId) throw invalid("targetId", "NOT_ALLOWED");
    const target = await findVisible(app, actor, eq(tickets.publicId, input.targetId), tx, true);
    const [existing] = await tx
      .select({ id: ticketRelations.id })
      .from(ticketRelations)
      .where(
        or(
          and(eq(ticketRelations.ticketId, source.id), eq(ticketRelations.targetTicketId, target.id)),
          and(eq(ticketRelations.ticketId, target.id), eq(ticketRelations.targetTicketId, source.id)),
        ),
      );
    if (existing) throw invalid("targetId", "DUPLICATE");
    if (input.kind === "duplicate") {
      const sourcePrimary = await primaryOf(tx, source.id);
      const targetPrimary = await primaryOf(tx, target.id);
      const [sourceIsPrimary] = await tx
        .select({ id: ticketRelations.id })
        .from(ticketRelations)
        .where(and(eq(ticketRelations.targetTicketId, source.id), eq(ticketRelations.kind, "duplicate")));
      if (sourcePrimary || targetPrimary || sourceIsPrimary) throw invalid("targetId", "NOT_ALLOWED");
      const [pending] = await tx
        .select({ id: githubTransfers.id })
        .from(githubTransfers)
        .where(and(eq(githubTransfers.ticketId, source.id), inArray(githubTransfers.status, [...PENDING])));
      if (pending) throw fail("TRANSFER_PENDING");
    }
    await tx
      .insert(ticketRelations)
      .values({ organizationId: actor.organizationId, kind: input.kind, ticketId: source.id, targetTicketId: target.id, createdBy: actor.userId });
    for (const [self, other] of [
      [source, target],
      [target, source],
    ] as const) {
      await tx.insert(ticketEvents).values({
        ticketId: self.id,
        kind: "relation_added",
        isPublic: false,
        actorUserId: actor.userId,
        detail: { kind: input.kind, role: input.kind === "duplicate" ? (self.id === source.id ? "duplicate" : "primary") : "related", other: ticketNumber(other.number) },
      });
    }
    await audit(tx, { actor, requestId }, { action: "ticket.relation_added", targetType: "ticket", targetId: source.publicId, after: { kind: input.kind, target: target.publicId } });
    return source;
  });
  return relationsView(app, actor, ticket);
}

export async function removeRelation(app: App, actor: Actor, ticketPublicId: string, relationPublicId: string, requestId: string) {
  assertStaff(actor);
  if (!uuid.safeParse(ticketPublicId).success || !uuid.safeParse(relationPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  await app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId), tx, true);
    const [relation] = await tx
      .select()
      .from(ticketRelations)
      .where(and(eq(ticketRelations.publicId, relationPublicId), or(eq(ticketRelations.ticketId, ticket.id), eq(ticketRelations.targetTicketId, ticket.id))));
    if (!relation) throw fail("RESOURCE_NOT_FOUND");
    // 상대 티켓도 볼 수 있어야 지운다.
    const otherId = relation.ticketId === ticket.id ? relation.targetTicketId : relation.ticketId;
    const other = await findVisible(app, actor, eq(tickets.id, otherId), tx);
    await tx.delete(ticketRelations).where(eq(ticketRelations.id, relation.id));
    for (const [self, peer] of [
      [ticket, other],
      [other, ticket],
    ] as const) {
      await tx.insert(ticketEvents).values({ ticketId: self.id, kind: "relation_removed", isPublic: false, actorUserId: actor.userId, detail: { kind: relation.kind, other: ticketNumber(peer.number) } });
    }
    await audit(tx, { actor, requestId }, { action: "ticket.relation_removed", targetType: "ticket", targetId: ticket.publicId, before: { kind: relation.kind } });
  });
}
