import { createHmac } from "node:crypto";
import { and, count, desc, eq, inArray, notInArray } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { customers, monitoringAlerts, monitoringEvents, monitoringSources, projects, ticketEvents, tickets, type MonitoringResult } from "../db/schema";
import { ApiError, fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { verifyWebhookSignature } from "../integrations/github";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { checkTicketFields, insertTicket, routeNewTicket, ticketNumber } from "./tickets";

/** 모니터링 수신과 경보 묶음(코드·상태 정의서 16.1·16.2, API 명세 20.1·20.2). */

const FUTURE_MS = 5 * 60_000;
const PAST_MS = 30 * 86_400_000;
const CLOSED = ["resolved", "closed"] as const;

type Source = typeof monitoringSources.$inferSelect;
type Event = typeof monitoringEvents.$inferSelect;

export const monitoringSecretOf = (secret: string, sourcePublicId: string, version: number) =>
  createHmac("sha256", secret).update(`monitoring:${sourcePublicId}:${version}`).digest("base64url");

export const alertPayload = z.object({
  eventId: text(200),
  status: z.enum(["firing", "resolved"]),
  alertKey: text(200),
  service: text(100),
  environment: text(50),
  occurredAt: z.iso.datetime({ offset: true }),
  title: text(200),
  summary: z.string().trim().max(5000).nullish(),
  severity: z.enum(["critical", "major", "minor", "info"]).nullish(),
  url: z.url().max(2000).nullish(),
});

const SEVERITY_TEXT = { critical: "심각", major: "높음", minor: "보통", info: "정보" } as const;

async function stamp(db: Db, source: Source, result: MonitoringResult, at: Date) {
  await db.update(monitoringSources).set({ lastReceivedAt: at, lastResult: result }).where(eq(monitoringSources.id, source.id));
}

async function eventResult(db: Db, event: Event) {
  const [alert] = event.alertId ? await db.select({ ticketId: monitoringAlerts.ticketId }).from(monitoringAlerts).where(eq(monitoringAlerts.id, event.alertId)) : [];
  const [ticket] = alert ? await db.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, alert.ticketId)) : [];
  return { eventId: event.publicId, outcome: event.outcome, ticket: ticket ? ticketNumber(ticket.number) : null };
}

/** 웹훅 한 건. 같은 소스는 소스 행 잠금으로 줄을 세워 반복 경보가 티켓 하나로 묶이게 한다. */
export async function receiveAlert(app: App, sourcePublicId: string, raw: Uint8Array, signature: string | null) {
  if (!uuid.safeParse(sourcePublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const [found] = await app.db.select().from(monitoringSources).where(eq(monitoringSources.publicId, sourcePublicId));
  if (!found || !found.isActive) throw fail("RESOURCE_NOT_FOUND");
  const now = app.now();
  if (!verifyWebhookSignature(monitoringSecretOf(app.env.AUTH_SECRET, found.publicId, found.secretVersion), raw, signature)) {
    await stamp(app.db, found, "auth_failed", now);
    throw fail("AUTH_REQUIRED");
  }
  let input: z.infer<typeof alertPayload>;
  try {
    const parsed = alertPayload.safeParse(JSON.parse(Buffer.from(raw).toString("utf8")));
    if (!parsed.success) throw new Error("invalid");
    input = parsed.data;
  } catch {
    throw fail("INVALID_REQUEST");
  }
  const occurredAt = new Date(input.occurredAt);
  const fields = [];
  if (!found.services.includes(input.service)) fields.push({ field: "service", code: "NOT_ALLOWED" as const });
  if (occurredAt.getTime() > now.getTime() + FUTURE_MS || occurredAt.getTime() < now.getTime() - PAST_MS) fields.push({ field: "occurredAt", code: "NOT_ALLOWED" as const });
  if (fields.length) {
    await stamp(app.db, found, "rejected", now);
    throw new ApiError("VALIDATION_FAILED", { fields });
  }

  return app.db.transaction(async (tx) => {
    const [source] = await tx.select().from(monitoringSources).where(eq(monitoringSources.id, found.id)).for("update");
    const [existing] = await tx
      .select()
      .from(monitoringEvents)
      .where(and(eq(monitoringEvents.sourceId, source.id), eq(monitoringEvents.externalId, input.eventId)));
    if (existing) {
      await stamp(tx, source, "duplicate", now);
      return { ...(await eventResult(tx, existing)), duplicate: true };
    }
    const [active] = await tx
      .select({ alert: monitoringAlerts })
      .from(monitoringAlerts)
      .innerJoin(tickets, eq(tickets.id, monitoringAlerts.ticketId))
      .where(
        and(
          eq(monitoringAlerts.sourceId, source.id),
          eq(monitoringAlerts.alertKey, input.alertKey),
          eq(monitoringAlerts.service, input.service),
          eq(monitoringAlerts.environment, input.environment),
          notInArray(tickets.status, [...CLOSED]),
        ),
      )
      .for("update", { of: monitoringAlerts });
    const base = {
      sourceId: source.id,
      externalId: input.eventId,
      status: input.status,
      alertKey: input.alertKey,
      service: input.service,
      environment: input.environment,
      severity: input.severity ?? null,
      title: input.title,
      summary: input.summary || null,
      url: input.url ?? null,
      occurredAt,
      receivedAt: now,
    };
    let event: Event;
    if (input.status === "firing" && active) {
      const alert = active.alert;
      await tx
        .update(monitoringAlerts)
        .set({ eventCount: alert.eventCount + 1, lastAt: occurredAt > alert.lastAt ? occurredAt : alert.lastAt, resolvedAt: null })
        .where(eq(monitoringAlerts.id, alert.id));
      [event] = await tx.insert(monitoringEvents).values({ ...base, outcome: "grouped", alertId: alert.id }).returning();
      await tx.insert(ticketEvents).values({
        ticketId: alert.ticketId,
        kind: "monitoring_alert",
        isPublic: false,
        detail: { eventId: event.publicId, source: source.name, count: alert.eventCount + 1, occurredAt: occurredAt.toISOString() },
      });
    } else if (input.status === "firing") {
      const ticket = await alertTicket(app, tx, source, input, occurredAt);
      const [alert] = await tx
        .insert(monitoringAlerts)
        .values({ sourceId: source.id, alertKey: input.alertKey, service: input.service, environment: input.environment, ticketId: ticket.id, firstAt: occurredAt, lastAt: occurredAt })
        .returning();
      [event] = await tx.insert(monitoringEvents).values({ ...base, outcome: "ticket_created", alertId: alert.id }).returning();
    } else if (active && occurredAt >= active.alert.lastAt) {
      await tx.update(monitoringAlerts).set({ resolvedAt: occurredAt }).where(eq(monitoringAlerts.id, active.alert.id));
      [event] = await tx.insert(monitoringEvents).values({ ...base, outcome: "resolved", alertId: active.alert.id }).returning();
      await tx.insert(ticketEvents).values({
        ticketId: active.alert.ticketId,
        kind: "monitoring_resolved",
        isPublic: false,
        detail: { eventId: event.publicId, source: source.name, occurredAt: occurredAt.toISOString() },
      });
    } else {
      [event] = await tx.insert(monitoringEvents).values({ ...base, outcome: "ignored" }).returning();
    }
    await stamp(tx, source, "accepted", now);
    return { ...(await eventResult(tx, event)), duplicate: false };
  });
}

async function alertTicket(app: App, tx: Tx, source: Source, input: z.infer<typeof alertPayload>, occurredAt: Date) {
  const title = `[${input.service}/${input.environment}] ${input.title}`.slice(0, 200);
  const lines = [
    input.summary || input.title,
    "",
    `모니터링 소스: ${source.name}`,
    `발생 시각: ${occurredAt.toISOString()}`,
    ...(input.severity ? [`심각도: ${SEVERITY_TEXT[input.severity]}`] : []),
    ...(input.url ? [`원본 경보: ${input.url}`] : []),
  ];
  const checked = await checkTicketFields(tx, source.organizationId, { type: "incident", title, body: lines.join("\n") });
  const ticket = await insertTicket(tx, { ...checked, organizationId: source.organizationId, customerId: source.customerId, projectId: source.projectId, channel: "monitoring", requesterUserId: null });
  await routeNewTicket(app, tx, ticket);
  await audit(
    tx,
    { system: true, organizationId: source.organizationId },
    { action: "ticket.created", targetType: "ticket", targetId: ticket.publicId, after: { channel: "monitoring", source: source.publicId, alertKey: input.alertKey } },
  );
  return ticket;
}

// ── 관리자: 소스 ────────────────────────────────────────────────

const services = z
  .array(text(100))
  .min(1)
  .max(20)
  .superRefine((v, ctx) => {
    if (new Set(v).size !== v.length) ctx.addIssue({ code: "custom", message: "duplicate", params: { code: "INVALID_FORMAT" } });
  });
export const sourceInput = z.strictObject({ name: text(100), services, customerId: uuid.nullish(), projectId: uuid.nullish() });
export const sourcePatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(100).optional(),
  services: services.optional(),
  customerId: uuid.nullish(),
  projectId: uuid.nullish(),
  isActive: z.boolean().optional(),
});

async function refsOf(db: Db, organizationId: number, input: { customerId?: string | null; projectId?: string | null }) {
  const out: { customerId?: number | null; projectId?: number | null } = {};
  if (input.customerId !== undefined) {
    if (!input.customerId) out.customerId = null;
    else {
      const [row] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.publicId, input.customerId), eq(customers.organizationId, organizationId)));
      if (!row) throw invalid("customerId", "NOT_ALLOWED");
      out.customerId = row.id;
    }
  }
  if (input.projectId !== undefined) {
    if (!input.projectId) out.projectId = null;
    else {
      const [row] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.publicId, input.projectId), eq(projects.organizationId, organizationId)));
      if (!row) throw invalid("projectId", "NOT_ALLOWED");
      out.projectId = row.id;
    }
  }
  return out;
}

async function nameTaken(db: Db, organizationId: number, name: string, except = 0) {
  const [row] = await db.select({ id: monitoringSources.id }).from(monitoringSources).where(and(eq(monitoringSources.organizationId, organizationId), eq(monitoringSources.name, name)));
  return !!row && row.id !== except;
}

async function sourceView(app: App, source: Source) {
  const [customer] = source.customerId ? await app.db.select().from(customers).where(eq(customers.id, source.customerId)) : [];
  const [project] = source.projectId ? await app.db.select().from(projects).where(eq(projects.id, source.projectId)) : [];
  const [events] = await app.db.select({ n: count() }).from(monitoringEvents).where(eq(monitoringEvents.sourceId, source.id));
  const [open] = await app.db
    .select({ n: count() })
    .from(monitoringAlerts)
    .innerJoin(tickets, eq(tickets.id, monitoringAlerts.ticketId))
    .where(and(eq(monitoringAlerts.sourceId, source.id), notInArray(tickets.status, [...CLOSED])));
  return {
    id: source.publicId,
    name: source.name,
    services: source.services,
    customer: customer ? { id: customer.publicId, name: customer.name } : null,
    project: project ? { id: project.publicId, name: project.name } : null,
    isActive: source.isActive,
    version: source.version,
    webhookUrl: `${app.env.APP_URL}/api/v1/webhooks/monitoring/${source.publicId}`,
    lastReceivedAt: iso(source.lastReceivedAt),
    lastResult: source.lastResult,
    counts: { events: events.n, openTickets: open.n },
    createdAt: iso(source.createdAt),
    updatedAt: iso(source.updatedAt),
  };
}

async function ownSource(db: Db, actor: Actor, publicId: string, lock = false) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  const select = db
    .select()
    .from(monitoringSources)
    .where(and(eq(monitoringSources.publicId, publicId), eq(monitoringSources.organizationId, actor.organizationId)));
  const [row] = lock ? await select.for("update") : await select;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function listSources(app: App, actor: Actor) {
  const rows = await app.db.select().from(monitoringSources).where(eq(monitoringSources.organizationId, actor.organizationId)).orderBy(monitoringSources.name);
  return Promise.all(rows.map((s) => sourceView(app, s)));
}

export async function createSource(app: App, actor: Actor, input: z.infer<typeof sourceInput>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    if (await nameTaken(tx, actor.organizationId, input.name)) throw invalid("name", "DUPLICATE");
    const refs = await refsOf(tx, actor.organizationId, input);
    const [created] = await tx
      .insert(monitoringSources)
      .values({ organizationId: actor.organizationId, name: input.name, services: input.services, customerId: refs.customerId ?? null, projectId: refs.projectId ?? null, createdBy: actor.userId })
      .returning();
    await audit(tx, { actor, requestId }, { action: "monitoring_source.created", targetType: "monitoring_source", targetId: created.publicId, after: { name: created.name, services: created.services } });
    return created;
  });
  return { ...(await sourceView(app, row)), secret: monitoringSecretOf(app.env.AUTH_SECRET, row.publicId, row.secretVersion) };
}

export async function updateSource(app: App, actor: Actor, publicId: string, input: z.infer<typeof sourcePatch>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const source = await ownSource(tx, actor, publicId, true);
    if (source.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (input.name !== undefined && (await nameTaken(tx, actor.organizationId, input.name, source.id))) throw invalid("name", "DUPLICATE");
    const refs = await refsOf(tx, actor.organizationId, input);
    const set = {
      ...refs,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.services !== undefined ? { services: input.services } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      version: source.version + 1,
      updatedAt: app.now(),
    };
    const [updated] = await tx.update(monitoringSources).set(set).where(eq(monitoringSources.id, source.id)).returning();
    await audit(tx, { actor, requestId }, {
      action: "monitoring_source.updated",
      targetType: "monitoring_source",
      targetId: source.publicId,
      before: { name: source.name, services: source.services, isActive: source.isActive },
      after: { name: updated.name, services: updated.services, isActive: updated.isActive },
    });
    return updated;
  });
  return sourceView(app, row);
}

export async function rotateSourceSecret(app: App, actor: Actor, publicId: string, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const source = await ownSource(tx, actor, publicId, true);
    const [updated] = await tx
      .update(monitoringSources)
      .set({ secretVersion: source.secretVersion + 1, updatedAt: app.now() })
      .where(eq(monitoringSources.id, source.id))
      .returning();
    await audit(tx, { actor, requestId }, { action: "monitoring_source.secret_rotated", targetType: "monitoring_source", targetId: source.publicId });
    return updated;
  });
  return { secret: monitoringSecretOf(app.env.AUTH_SECRET, row.publicId, row.secretVersion) };
}

export async function sourceEvents(app: App, actor: Actor, publicId: string, query: { limit: number; cursor: string | null }) {
  const source = await ownSource(app.db, actor, publicId);
  const rows = await app.db
    .select({ event: monitoringEvents, cursorTime: cursorTime(monitoringEvents.receivedAt), cursorId: monitoringEvents.id })
    .from(monitoringEvents)
    .where(and(eq(monitoringEvents.sourceId, source.id), afterCursor(app.env.AUTH_SECRET, query.cursor, monitoringEvents.receivedAt, monitoringEvents.id)))
    .orderBy(desc(monitoringEvents.receivedAt), desc(monitoringEvents.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  const alertIds = [...new Set(page.items.map((r) => r.event.alertId).filter((v): v is number => v !== null))];
  const linked = alertIds.length
    ? await app.db
        .select({ alertId: monitoringAlerts.id, id: tickets.publicId, number: tickets.number })
        .from(monitoringAlerts)
        .innerJoin(tickets, eq(tickets.id, monitoringAlerts.ticketId))
        .where(inArray(monitoringAlerts.id, alertIds))
    : [];
  return {
    items: page.items.map(({ event }) => {
      const ticket = linked.find((l) => l.alertId === event.alertId);
      return {
        id: event.publicId,
        eventId: event.externalId,
        status: event.status,
        alertKey: event.alertKey,
        service: event.service,
        environment: event.environment,
        severity: event.severity,
        title: event.title,
        occurredAt: iso(event.occurredAt),
        receivedAt: iso(event.receivedAt),
        outcome: event.outcome,
        ticket: ticket ? { id: ticket.id, number: ticketNumber(ticket.number) } : null,
      };
    }),
    nextCursor: page.nextCursor,
  };
}
