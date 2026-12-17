import { createHmac } from "node:crypto";
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import type { Database } from "../db/client";
import { CHANNEL_EVENTS, channelDeliveries, notificationChannels, projects, teams, tickets, type ChannelEvent, type NotificationKind } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { CHANNEL_QUEUE, CHANNEL_RETRY } from "../integrations/queue";
import { openSecret, randomToken, sealSecret } from "../security/keys";
import { audit } from "./audit";
import type { Db } from "./accounts";
import { iso } from "./paging";
import { publishWorkChannelEvent } from "./work-channel-events";

/**
 * 외부 알림 채널(F-29, API 명세 24.3·24.4, 코드·상태 정의서 20.3).
 * 팀 채팅방 같은 외부 수신 주소로 알림을 보내기만 한다. 주소와 서명 비밀값은 암호화해 두고 다시 내보내지 않는다.
 */
export const CHANNEL_LIMIT = 20;
export const AUTO_DISABLE_AFTER = 10;
export const DELIVERY_RETENTION_DAYS = 30;
const PURPOSE = "unknot:channel";
const DAY_MS = 86_400_000;

type Channel = typeof notificationChannels.$inferSelect;
type Delivery = typeof channelDeliveries.$inferSelect;

const events = z.array(z.enum(CHANNEL_EVENTS)).min(1).max(CHANNEL_EVENTS.length);
const address = z.string().trim().min(1).max(2000);
export const channelInput = z.strictObject({
  name: text(60),
  format: z.enum(["slack", "json"]),
  url: address,
  events,
  teamId: uuid.nullish(),
  projectId: uuid.nullish(),
});
export const channelPatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(60).optional(),
  url: address.optional(),
  events: events.optional(),
  teamId: uuid.nullable().optional(),
  projectId: uuid.nullable().optional(),
  isActive: z.boolean().optional(),
});

async function view(db: Db, row: Channel) {
  const [team] = row.teamId ? await db.select({ id: teams.publicId, name: teams.name }).from(teams).where(eq(teams.id, row.teamId)) : [];
  const [project] = row.projectId ? await db.select({ id: projects.publicId, name: projects.name }).from(projects).where(eq(projects.id, row.projectId)) : [];
  return {
    id: row.publicId,
    name: row.name,
    format: row.format,
    urlHost: row.urlHost,
    events: row.events,
    team: team ?? null,
    project: project ?? null,
    isActive: row.isActive,
    autoDisabledAt: row.autoDisabledAt ? iso(row.autoDisabledAt) : null,
    consecutiveFailures: row.consecutiveFailures,
    lastSentAt: row.lastSentAt ? iso(row.lastSentAt) : null,
    lastFailedAt: row.lastFailedAt ? iso(row.lastFailedAt) : null,
    lastError: row.lastError,
    version: row.version,
    archivedAt: row.archivedAt ? iso(row.archivedAt) : null,
  };
}

/** 변경 이력에 남길 값. 주소는 호스트만, 비밀값은 남기지 않는다. */
const auditShape = (row: Channel) => ({ name: row.name, format: row.format, urlHost: row.urlHost, events: row.events, teamId: row.teamId, projectId: row.projectId, isActive: row.isActive });

async function load(db: Db, actor: Actor, publicId: string, lock = false) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  const query = db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.publicId, publicId), eq(notificationChannels.organizationId, actor.organizationId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

async function checkedUrl(app: App, value: string) {
  const verdict = await app.outbound.check(value);
  if (verdict === "invalid") throw invalid("url", "INVALID_FORMAT");
  if (verdict === "not_allowed") throw invalid("url", "NOT_ALLOWED");
  return { sealed: sealSecret(app.env.AUTH_SECRET, PURPOSE, value), host: new URL(value).hostname };
}

async function refOf(db: Db, table: typeof teams | typeof projects, organizationId: number, publicId: string | null | undefined, field: string) {
  if (!publicId) return null;
  const [row] = await db.select({ id: table.id }).from(table).where(and(eq(table.publicId, publicId), eq(table.organizationId, organizationId)));
  if (!row) throw invalid(field, "NOT_ALLOWED");
  return row.id;
}

async function assertNameFree(db: Db, organizationId: number, name: string, exceptId?: number) {
  const [taken] = await db
    .select({ id: notificationChannels.id })
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.organizationId, organizationId),
        isNull(notificationChannels.archivedAt),
        sql`lower(${notificationChannels.name}) = lower(${name})`,
        exceptId ? sql`${notificationChannels.id} <> ${exceptId}` : undefined,
      ),
    );
  if (taken) throw invalid("name", "DUPLICATE");
}

export async function listChannels(app: App, actor: Actor) {
  const rows = await app.db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.organizationId, actor.organizationId), isNull(notificationChannels.archivedAt)))
    .orderBy(asc(sql`lower(${notificationChannels.name})`));
  return { items: await Promise.all(rows.map((row) => view(app.db, row))), events: CHANNEL_EVENTS, limit: CHANNEL_LIMIT };
}

export async function createChannel(app: App, actor: Actor, input: z.infer<typeof channelInput>, requestId: string) {
  const url = await checkedUrl(app, input.url);
  const secret = input.format === "json" ? randomToken(32) : null;
  return app.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notification_channel:${actor.organizationId}`}))`);
    const [used] = await tx
      .select({ n: count() })
      .from(notificationChannels)
      .where(and(eq(notificationChannels.organizationId, actor.organizationId), isNull(notificationChannels.archivedAt)));
    if (used.n >= CHANNEL_LIMIT) throw invalid("name", "NOT_ALLOWED");
    await assertNameFree(tx, actor.organizationId, input.name);
    const [row] = await tx
      .insert(notificationChannels)
      .values({
        organizationId: actor.organizationId,
        name: input.name,
        format: input.format,
        urlSealed: url.sealed,
        urlHost: url.host,
        secretSealed: secret ? sealSecret(app.env.AUTH_SECRET, PURPOSE, secret) : null,
        events: [...new Set(input.events)],
        teamId: await refOf(tx, teams, actor.organizationId, input.teamId, "teamId"),
        projectId: await refOf(tx, projects, actor.organizationId, input.projectId, "projectId"),
        createdBy: actor.userId,
      })
      .returning();
    await audit(tx, { actor, requestId }, { action: "notification_channel.created", targetType: "notification_channel", targetId: row.publicId, after: auditShape(row) });
    // 서명 비밀값은 이번 한 번만 보여 준다.
    return { ...(await view(tx, row)), ...(secret ? { secret } : {}) };
  });
}

export async function updateChannel(app: App, actor: Actor, publicId: string, input: z.infer<typeof channelPatch>, requestId: string) {
  const url = input.url === undefined ? null : await checkedUrl(app, input.url);
  return app.db.transaction(async (tx) => {
    const before = await load(tx, actor, publicId, true);
    if (before.archivedAt) throw fail("INVALID_TRANSITION");
    if (before.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (input.name !== undefined && input.name.toLowerCase() !== before.name.toLowerCase()) await assertNameFree(tx, actor.organizationId, input.name, before.id);
    const set: Partial<Channel> = { version: before.version + 1, updatedAt: app.now() };
    if (input.name !== undefined) set.name = input.name;
    if (url) Object.assign(set, { urlSealed: url.sealed, urlHost: url.host });
    if (input.events !== undefined) set.events = [...new Set(input.events)];
    if (input.teamId !== undefined) set.teamId = await refOf(tx, teams, actor.organizationId, input.teamId, "teamId");
    if (input.projectId !== undefined) set.projectId = await refOf(tx, projects, actor.organizationId, input.projectId, "projectId");
    if (input.isActive !== undefined) {
      set.isActive = input.isActive;
      // 다시 켜면 연속 실패를 처음부터 센다.
      if (input.isActive) Object.assign(set, { consecutiveFailures: 0, autoDisabledAt: null });
    }
    const [row] = await tx.update(notificationChannels).set(set).where(eq(notificationChannels.id, before.id)).returning();
    await audit(tx, { actor, requestId }, { action: "notification_channel.updated", targetType: "notification_channel", targetId: row.publicId, before: auditShape(before), after: auditShape(row) });
    return view(tx, row);
  });
}

export async function rotateChannelSecret(app: App, actor: Actor, publicId: string, requestId: string) {
  return app.db.transaction(async (tx) => {
    const before = await load(tx, actor, publicId, true);
    if (before.archivedAt || before.format !== "json") throw fail("INVALID_TRANSITION");
    const secret = randomToken(32);
    await tx
      .update(notificationChannels)
      .set({ secretSealed: sealSecret(app.env.AUTH_SECRET, PURPOSE, secret), version: before.version + 1, updatedAt: app.now() })
      .where(eq(notificationChannels.id, before.id));
    await audit(tx, { actor, requestId }, { action: "notification_channel.secret_rotated", targetType: "notification_channel", targetId: before.publicId });
    return { secret };
  });
}

export async function archiveChannel(app: App, actor: Actor, publicId: string, requestId: string) {
  return app.db.transaction(async (tx) => {
    const before = await load(tx, actor, publicId, true);
    if (before.archivedAt) return view(tx, before);
    const [row] = await tx
      .update(notificationChannels)
      .set({ archivedAt: app.now(), isActive: false, version: before.version + 1, updatedAt: app.now() })
      .where(eq(notificationChannels.id, before.id))
      .returning();
    await audit(tx, { actor, requestId }, { action: "notification_channel.archived", targetType: "notification_channel", targetId: row.publicId, before: auditShape(before), after: auditShape(row) });
    return view(tx, row);
  });
}

/** 시험 발송. 꺼진 채널로도 보내고, 실패해도 연속 실패에 세지 않는다. */
export async function testChannel(app: App, actor: Actor, publicId: string, requestId: string) {
  return app.db.transaction(async (tx) => {
    const channel = await load(tx, actor, publicId);
    if (channel.archivedAt) throw fail("INVALID_TRANSITION");
    const [delivery] = await tx
      .insert(channelDeliveries)
      .values({
        organizationId: channel.organizationId,
        channelId: channel.id,
        kind: "test",
        payload: { text: "[시험 발송] 알림 채널이 연결됐습니다.", url: `${app.env.APP_URL}/admin/settings`, ticket: null, detail: {} },
      })
      .returning();
    await app.queue.send(tx, CHANNEL_QUEUE, { deliveryId: delivery.publicId }, { retry: CHANNEL_RETRY });
    await audit(tx, { actor, requestId }, { action: "notification_channel.tested", targetType: "notification_channel", targetId: channel.publicId });
    return { deliveryId: delivery.publicId };
  });
}

export async function listChannelDeliveries(app: App, actor: Actor, publicId: string, limit: number) {
  const channel = await load(app.db, actor, publicId);
  const rows = await app.db
    .select({ delivery: channelDeliveries, ticket: { id: tickets.publicId, number: tickets.number } })
    .from(channelDeliveries)
    .leftJoin(tickets, eq(tickets.id, channelDeliveries.ticketId))
    .where(eq(channelDeliveries.channelId, channel.id))
    .orderBy(desc(channelDeliveries.createdAt), desc(channelDeliveries.id))
    .limit(Math.min(Math.max(limit, 1), 50));
  return {
    items: rows.map(({ delivery, ticket }) => ({
      id: delivery.publicId,
      kind: delivery.kind,
      ticket: ticket?.id ? { id: ticket.id, number: `TKT-${ticket.number}` } : null,
      status: delivery.status,
      attempts: delivery.attempts,
      lastError: delivery.lastError,
      createdAt: iso(delivery.createdAt),
      sentAt: delivery.sentAt ? iso(delivery.sentAt) : null,
    })),
  };
}

// ── 알림을 채널로 ────────────────────────────────────────────────

export type ChannelNotice = {
  kind: NotificationKind;
  organizationId: number;
  ticket?: { id: number; publicId: string; number: number; title: string };
  detail: Record<string, unknown>;
  /** 티켓 없는 알림(저장소 배포)이 속한 프로젝트. 프로젝트로 거르는 채널이 이 값으로 고른다. */
  projectIds?: number[];
  projectPaths?: Record<number, string>;
  /** 주면 같은 채널에 같은 키로는 한 번만 보낸다. */
  dedupeKey?: string;
};

const deadlineName = (d: Record<string, unknown>) => (d.deadline === "response" ? "첫 응답" : "해결");
const TITLES: Record<ChannelEvent, (d: Record<string, unknown>) => string> = {
  ticket_created: () => "새 요청 접수",
  sla_warning: (d) => `${deadlineName(d)} 기한 임박`,
  sla_breached: (d) => `${deadlineName(d)} 기한 초과`,
  reopen_requested: () => "재오픈 요청",
  approval_requested: () => "승인 요청",
  transfer_failed: (d) => (d.status === "needs_review" ? "GitHub 이관 확인 필요" : "GitHub 이관 실패"),
  mail_held: () => "수신 메일 보류",
  repository_deployment: (d) => `${d.kind === "rollback" ? "운영 롤백" : "운영 배포"} ${d.result === "success" ? "성공" : "실패"}`,
  project_qa_ready: () => "개발 작업 완료 · 검증 요청",
  deployment_confirmation_missing: () => "운영 반영 확인 누락",
};
/** 채널로 내보내는 상세 값. 종류마다 정한 것만 보낸다(고객 연락처·본문·고객사 이름은 없다). */
const DETAIL_KEYS: Record<ChannelEvent, string[]> = {
  ticket_created: [],
  sla_warning: ["deadline", "dueAt"],
  sla_breached: ["deadline", "dueAt"],
  reopen_requested: [],
  approval_requested: [],
  transfer_failed: ["status"],
  mail_held: ["reason"],
  repository_deployment: ["label", "fullName", "environment", "version", "result", "kind", "projectName"],
  project_qa_ready: [],
  deployment_confirmation_missing: [],
};

const isChannelEvent = (kind: string): kind is ChannelEvent => (CHANNEL_EVENTS as readonly string[]).includes(kind);

function payloadOf(app: App, notice: ChannelNotice & { kind: ChannelEvent }) {
  const d = notice.detail;
  const detail = Object.fromEntries(DETAIL_KEYS[notice.kind].filter((key) => d[key] !== undefined && d[key] !== null).map((key) => [key, d[key]]));
  const title = TITLES[notice.kind](d);
  let subject: string;
  let sourcePath: string;
  if (notice.ticket) {
    subject = `TKT-${notice.ticket.number} ${notice.ticket.title}`;
    sourcePath = `/ops/tickets/${notice.ticket.publicId}`;
  } else if (notice.kind === "repository_deployment") {
    subject = [`${String(d.label ?? "")}(${String(d.fullName ?? "")})`, d.version ? String(d.version) : null, d.environment ? String(d.environment) : null].filter(Boolean).join(" · ");
    sourcePath = d.projectId ? `/ops/projects/${String(d.projectId)}` : "/ops/projects";
  } else {
    subject = "보류된 메일을 확인해 주세요.";
    sourcePath = "/admin/email-deliveries";
  }
  return { sourcePath, payload: {
    text: `[${title}] ${subject}`,
    url: `${app.env.APP_URL}${sourcePath}`,
    ticket: notice.ticket ? { id: notice.ticket.publicId, number: `TKT-${notice.ticket.number}`, title: notice.ticket.title } : null,
    detail,
  } };
}

/**
 * 알림을 만든 트랜잭션 안에서 부른다. 그 종류를 받는 켜진 채널마다 발송 기록을 만들고 큐에 넣는다.
 * 채널은 사람이 아니라 조회 범위 검사를 거치지 않는다. 그래서 보낼 수 있는 종류와 내용을 좁혀 둔다.
 */
export async function dispatchChannels(app: App, tx: Db, notice: ChannelNotice) {
  const kind = notice.kind;
  if (!isChannelEvent(kind)) return 0;
  const channels = await tx
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.organizationId, notice.organizationId),
        eq(notificationChannels.isActive, true),
        isNull(notificationChannels.archivedAt),
        sql`${kind} = any(${notificationChannels.events})`,
      ),
    );
  const [scope] = notice.ticket ? await tx.select({ teamId: tickets.teamId, projectId: tickets.projectId }).from(tickets).where(eq(tickets.id, notice.ticket.id)) : [];
  const projectIds = notice.ticket ? (scope?.projectId ? [scope.projectId] : []) : (notice.projectIds ?? []);
  const { payload, sourcePath } = payloadOf(app, { ...notice, kind });
  await publishWorkChannelEvent(tx, {
    kind, organizationId: notice.organizationId, teamId: scope?.teamId ?? null, projectIds,
    projectPaths: notice.projectPaths, ticketId: notice.ticket?.id ?? null, body: payload.text, sourcePath,
    dedupeKey: notice.dedupeKey, at: app.now(),
  });
  let queued = 0;
  for (const channel of channels) {
    // 팀으로 거르는 채널은 티켓 없는 알림을 받지 않는다.
    if (channel.teamId && channel.teamId !== (scope?.teamId ?? null)) continue;
    if (channel.projectId && !projectIds.includes(channel.projectId)) continue;
    const [delivery] = await tx
      .insert(channelDeliveries)
      .values({ organizationId: channel.organizationId, channelId: channel.id, kind, ticketId: notice.ticket?.id ?? null, payload, dedupeKey: notice.dedupeKey ?? null })
      .onConflictDoNothing()
      .returning();
    if (!delivery) continue;
    await app.queue.send(tx, CHANNEL_QUEUE, { deliveryId: delivery.publicId }, { retry: CHANNEL_RETRY });
    queued++;
  }
  return queued;
}

/** Slack 계열 문법에서 사용자 글(티켓 제목)이 언급이나 링크로 읽히지 않게 한다. */
const escapeSlack = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function requestOf(app: App, channel: Channel, delivery: Delivery) {
  const payload = delivery.payload as { text: string; url: string; ticket: unknown; detail: unknown };
  if (channel.format === "slack") {
    return { body: JSON.stringify({ text: `${escapeSlack(payload.text)}\n${payload.url}` }), headers: { "Content-Type": "application/json" } as Record<string, string> };
  }
  const body = JSON.stringify({ id: delivery.publicId, event: delivery.kind, occurredAt: iso(delivery.createdAt), text: payload.text, url: payload.url, ticket: payload.ticket ?? null, detail: payload.detail ?? {} });
  const secret = channel.secretSealed ? openSecret(app.env.AUTH_SECRET, PURPOSE, channel.secretSealed) : null;
  if (!secret) return null;
  const at = Math.floor(app.now().getTime() / 1000);
  return {
    body,
    headers: {
      "Content-Type": "application/json",
      "X-Unknot-Event": delivery.kind,
      "X-Unknot-Delivery": delivery.publicId,
      "X-Unknot-Signature": `t=${at},v1=${signChannelBody(secret, at, body)}`,
    } as Record<string, string>,
  };
}

/** 받는 쪽이 검증할 서명: HMAC-SHA256(비밀값, "<초>.<본문>"). */
export const signChannelBody = (secret: string, at: number, body: string) => createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");

/**
 * 워커: 발송 기록 한 건을 보낸다. 일시 오류는 던져서 큐가 다시 시도하게 하고,
 * 끝내 실패하면 기록을 failed 로 두고 채널의 연속 실패를 센다. 10번 이어지면 채널을 끈다.
 */
export async function deliverChannel(app: Pick<App, "db" | "env" | "now" | "outbound">, deliveryPublicId: string, retryCount = 0) {
  const [row] = await app.db
    .select({ delivery: channelDeliveries, channel: notificationChannels })
    .from(channelDeliveries)
    .innerJoin(notificationChannels, eq(notificationChannels.id, channelDeliveries.channelId))
    .where(eq(channelDeliveries.publicId, deliveryPublicId));
  if (!row || row.delivery.status !== "queued") return "skipped" as const;
  const { delivery, channel } = row;
  const isTest = delivery.kind === "test";

  const giveUp = async (error: string, countFailure: boolean) => {
    const now = app.now();
    await app.db.transaction(async (tx) => {
      await tx
        .update(channelDeliveries)
        .set({ status: "failed", attempts: sql`${channelDeliveries.attempts} + 1`, lastError: error.slice(0, 500) })
        .where(eq(channelDeliveries.id, delivery.id));
      if (!countFailure) return;
      const [after] = await tx
        .update(notificationChannels)
        .set({ consecutiveFailures: sql`${notificationChannels.consecutiveFailures} + 1`, lastFailedAt: now, lastError: error.slice(0, 500), updatedAt: now })
        .where(eq(notificationChannels.id, channel.id))
        .returning();
      if (after.isActive && after.consecutiveFailures >= AUTO_DISABLE_AFTER) {
        await tx.update(notificationChannels).set({ isActive: false, autoDisabledAt: now, version: after.version + 1 }).where(eq(notificationChannels.id, channel.id));
        await audit(
          tx,
          { system: true, organizationId: channel.organizationId },
          { action: "notification_channel.auto_disabled", targetType: "notification_channel", targetId: channel.publicId, after: { consecutiveFailures: after.consecutiveFailures, lastError: error.slice(0, 500) } },
        );
      }
    });
    return "failed" as const;
  };

  if (channel.archivedAt || (!channel.isActive && !isTest)) return giveUp("채널이 꺼져 있어 보내지 않았습니다.", false);
  const url = openSecret(app.env.AUTH_SECRET, PURPOSE, channel.urlSealed);
  const request = url ? requestOf(app as App, channel, delivery) : null;
  if (!url || !request) return giveUp("저장한 주소를 읽을 수 없습니다. 주소를 다시 넣어 주세요.", !isTest);

  const result = await app.outbound.post(url, request.body, request.headers);
  if (result.ok) {
    const now = app.now();
    await app.db.transaction(async (tx) => {
      await tx
        .update(channelDeliveries)
        .set({ status: "sent", sentAt: now, attempts: sql`${channelDeliveries.attempts} + 1`, lastError: null })
        .where(eq(channelDeliveries.id, delivery.id));
      await tx.update(notificationChannels).set({ lastSentAt: now, consecutiveFailures: 0, updatedAt: now }).where(eq(notificationChannels.id, channel.id));
    });
    return "sent" as const;
  }
  if (result.retryable && retryCount < CHANNEL_RETRY.retryLimit) {
    await app.db
      .update(channelDeliveries)
      .set({ attempts: sql`${channelDeliveries.attempts} + 1`, lastError: result.error.slice(0, 500) })
      .where(eq(channelDeliveries.id, delivery.id));
    throw new Error(`채널 발송 실패, 다시 시도합니다: ${result.error}`);
  }
  return giveUp(result.error, !isTest);
}

/** 워커 정리 작업: 보존 기간이 지난 발송 기록을 지운다. */
export async function cleanupChannelDeliveries(db: Database, now = new Date()) {
  await db.delete(channelDeliveries).where(lt(channelDeliveries.createdAt, new Date(now.getTime() - DELIVERY_RETENTION_DAYS * DAY_MS)));
}

/** 운영 점검: 최근 24시간 실패한 발송과 자동으로 꺼진 채널. */
export async function channelHealth(app: App, organizationId: number) {
  const [failed] = await app.db
    .select({ n: count() })
    .from(channelDeliveries)
    .where(and(eq(channelDeliveries.organizationId, organizationId), eq(channelDeliveries.status, "failed"), gte(channelDeliveries.createdAt, new Date(app.now().getTime() - DAY_MS))));
  const disabled = await app.db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.organizationId, organizationId), isNull(notificationChannels.archivedAt), isNotNull(notificationChannels.autoDisabledAt)))
    .orderBy(desc(notificationChannels.autoDisabledAt));
  return {
    failed24h: failed.n,
    disabled: disabled.map((c) => ({ id: c.publicId, name: c.name, autoDisabledAt: iso(c.autoDisabledAt!), lastError: c.lastError })),
  };
}
