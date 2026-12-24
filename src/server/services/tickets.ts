import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { TICKET_WORK_PHASES, ticketElapsed, type TicketWorkPhase, type TicketWorkSummary } from "@/lib/ticket-work";
import type { App } from "../app";
import { denyToken, isCustomerRole, isStaff, type Actor } from "../auth/actor";
import {
  attachments,
  cycles,
  customerProjects,
  customers,
  organizations,
  projects,
  replyDrafts,
  tasks,
  teams,
  ticketMessages,
  timeEntries,
  serviceSubtypes,
  submissions,
  ticketCounters,
  ticketDispositions,
  ticketEvents,
  ticketParticipants,
  ticketSatisfaction,
  tickets,
  uploads,
  users,
  type Channel,
  type Priority,
  type TicketStatus,
  type TicketType,
} from "../db/schema";
import { ApiError, fail, invalid, type FieldError } from "../http/errors";
import { bodyText, optionalText, text, uuid } from "../http/input";
import { sha256 } from "../security/keys";
import type { Db } from "./accounts";
import { audit, type AuditBy } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { intakeProjectId } from "./customer-projects";
import { customerInScope, projectScope, staffCustomerScope, ticketScope } from "./scope";
import { adminIds, notify, teamMemberIds } from "./notify";
import { dispatchChannels } from "./channels";
import { defaultAssignment, PRIORITIES } from "./triage";
import { developmentOf, TRANSFER_ATTENTION } from "./development";
import { autoTriage } from "./triage-run";
import { assertApproved, canAccessApproval, ensureApproval } from "./approvals";
import { canWriteProject } from "./development";
import { activeSubtypes, ALLOWED_EXTRA, findVisible, isOwner, publishedReleaseOf, ticketNumber, type TicketFields } from "./ticket-core";
import { primaryOf } from "./relations";
import { syncOla } from "./ola";
import { attachDeadlines } from "./sla";
import { allowedExtraFor, applyRequestRules, settingsOf } from "./request-config";
import { slaCondition, slaSummary } from "./sla-state";
import { replyTokenHash, replyTokenOf } from "./reply-token";

export { activeSubtypes, ALLOWED_EXTRA, findVisible, isOwner, ticketNumber, type TicketFields } from "./ticket-core";

export const TICKET_TYPES = ["incident", "bug", "service_request", "improvement"] as const;
export const TICKET_STATUSES = ["new", "in_progress", "waiting_for_requester", "resolved", "closed"] as const;
export const CHANNELS = ["portal", "public_form", "widget", "email", "api", "monitoring"] as const;
export const MAX_ATTACHMENTS = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const CONTENT_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "text/csv"];
export const UPLOAD_URL_SECONDS = 10 * 60;
export const UPLOAD_TTL_MS = 60 * 60_000;
export const DOWNLOAD_URL_SECONDS = 60;
export const LIMITS_VIEW = { maxAttachments: MAX_ATTACHMENTS, maxFileBytes: MAX_FILE_BYTES, contentTypes: CONTENT_TYPES };

/** 접수 입력의 공통 칸. 포털, 공개 양식, 위젯, MCP 가 같은 스키마를 쓴다. */
export const ticketFieldShape = {
  type: z.enum(TICKET_TYPES),
  subtype: optionalText(30),
  title: text(200),
  body: bodyText(20000),
  environment: optionalText(2000),
  reproSteps: optionalText(5000),
  expectedResult: optionalText(2000),
  doneCriteria: optionalText(2000),
};
export const uploadInput = z.strictObject({ fileName: text(255), contentType: text(100), sizeBytes: z.number().int().min(1) });
export const portalTicketInput = z.strictObject({
  ...ticketFieldShape,
  customerId: uuid.nullish(),
  attachments: z.array(z.strictObject({ uploadId: uuid })).max(MAX_ATTACHMENTS).optional(),
  configVersion: z.number().int().min(1).optional().describe("요청 양식 설정 버전(API 명세 21.1). 다르면 409"),
});

/** 유형에 맞지 않는 칸을 거절하고 세부 유형을 정한다. */
export async function checkTicketFields(db: Db, organizationId: number, input: TicketFields) {
  const fields: FieldError[] = [];
  const extra = (["environment", "reproSteps", "expectedResult", "doneCriteria"] as const).filter((name) => !!input[name]);
  const enabled = extra.some((name) => !ALLOWED_EXTRA[input.type].includes(name))
    ? allowedExtraFor((await settingsOf(db, organizationId)).find((setting) => setting.type === input.type)!)
    : ALLOWED_EXTRA[input.type];
  for (const name of extra) if (!enabled.includes(name)) fields.push({ field: name, code: "NOT_ALLOWED" });
  let subtypeId: number | null = null;
  if (input.type === "service_request") {
    const [subtype] = await db
      .select()
      .from(serviceSubtypes)
      .where(
        and(
          eq(serviceSubtypes.organizationId, organizationId),
          eq(serviceSubtypes.code, input.subtype ?? "inquiry"),
          eq(serviceSubtypes.isActive, true),
        ),
      );
    if (!subtype) fields.push({ field: "subtype", code: "NOT_ALLOWED" });
    else subtypeId = subtype.id;
  } else if (input.subtype) {
    fields.push({ field: "subtype", code: "NOT_ALLOWED" });
  }
  if (fields.length) throw new ApiError("VALIDATION_FAILED", { fields });
  return {
    type: input.type,
    subtypeId,
    title: input.title,
    body: input.body,
    environment: input.environment ?? null,
    reproSteps: input.reproSteps ?? null,
    expectedResult: input.expectedResult ?? null,
    doneCriteria: input.doneCriteria ?? null,
  };
}

/** 티켓, 요청자 참여 행, 접수 이력을 만든다. 번호는 조직별 순번 행에서 받는다. */
export async function insertTicket(
  tx: Db,
  input: Awaited<ReturnType<typeof checkTicketFields>> & {
    organizationId: number;
    customerId: number | null;
    projectId?: number | null;
    channel: Channel;
    formId?: number | null;
    requesterUserId: number | null;
    replyEmail?: string | null;
    /** 첨부를 트랜잭션 밖에서 먼저 복사할 때 저장 경로에 쓰려고 미리 정한 식별값. 없으면 DB 가 만든다. */
    publicId?: string;
  },
) {
  const projectId = input.projectId === undefined
    ? await intakeProjectId(tx, input.organizationId, input.customerId)
    : input.projectId;
  const [counter] = await tx
    .update(ticketCounters)
    .set({ lastNumber: sql`${ticketCounters.lastNumber} + 1` })
    .where(eq(ticketCounters.organizationId, input.organizationId))
    .returning({ number: ticketCounters.lastNumber });
  const [ticket] = await tx
    .insert(tickets)
    .values({
      ...(input.publicId ? { publicId: input.publicId } : {}),
      organizationId: input.organizationId,
      number: counter.number,
      customerId: input.customerId,
      projectId,
      channel: input.channel,
      formId: input.formId ?? null,
      type: input.type,
      intakeType: input.type,
      subtypeId: input.subtypeId,
      title: input.title,
      body: input.body,
      environment: input.environment,
      reproSteps: input.reproSteps,
      expectedResult: input.expectedResult,
      doneCriteria: input.doneCriteria,
      requesterUserId: input.requesterUserId,
      requesterContact: input.requesterUserId ? "account" : input.replyEmail ? "email" : "none",
      replyEmail: input.requesterUserId ? null : (input.replyEmail ?? null),
    })
    .returning();
  if (input.requesterUserId) {
    await tx.insert(ticketParticipants).values({ ticketId: ticket.id, userId: input.requesterUserId, role: "requester" });
  }
  await tx.insert(ticketEvents).values({ ticketId: ticket.id, kind: "created", isPublic: true, actorUserId: input.requesterUserId });
  return ticket;
}

/**
 * 접수 직후의 기본 배정과 접수 알림(코드·상태 정의서 9.5). 접수와 같은 트랜잭션에서 부른다.
 * 담당자가 정해지면 그 사람에게, 팀만 정해지면 팀 구성원에게, 아무도 없으면 관리자에게 알린다.
 */
export async function routeNewTicket(app: App, tx: Db, ticket: typeof tickets.$inferSelect, customerPortal = false) {
  // 회신 토큰 해시(코드·상태 정의서 13.5). 모든 접수 경로가 이 함수를 지난다.
  await tx.update(tickets).set({ replyTokenHash: replyTokenHash(replyTokenOf(app.env.AUTH_SECRET, ticket.publicId)) }).where(eq(tickets.id, ticket.id));
  const { teamId, assigneeUserId } = await defaultAssignment(tx, ticket);
  const now = app.now();
  if (teamId) {
    await tx
      .update(tickets)
      .set({ teamId, assigneeUserId, firstAssignedAt: assigneeUserId ? now : null })
      .where(eq(tickets.id, ticket.id));
    await tx.insert(ticketEvents).values({
      ticketId: ticket.id,
      kind: "assigned",
      isPublic: false,
      detail: { by: "rule", teamId, assigneeUserId },
    });
  }
  const ref = { ...ticket };
  const detail = ticket.channel !== "portal" || customerPortal ? { intakeChannel: ticket.channel } : {};
  if (assigneeUserId) {
    await notify(app, tx, { kind: "ticket_assigned", organizationId: ticket.organizationId, userIds: [assigneeUserId], ticket: ref, detail });
    // 규칙으로 바로 배정된 티켓도 채널에는 새 요청으로 알린다(사람에게는 배정 알림만 간다).
    await dispatchChannels(app, tx, { kind: "ticket_created", organizationId: ticket.organizationId, ticket: ref, detail: {} });
  } else {
    const team = await teamMemberIds(tx, teamId);
    const ids = team.length ? team : await adminIds(tx, ticket.organizationId);
    await notify(app, tx, { kind: "ticket_created", organizationId: ticket.organizationId, userIds: ids, ticket: ref, actorUserId: ticket.requesterUserId, detail });
  }
  // 고객 SLA 기한(코드·상태 정의서 14.2).
  await attachDeadlines(app, tx, ticket);
  // 팀 OLA 구간과 사전 승인(코드·상태 정의서 18.4, 18.5).
  const [routed] = await tx.select().from(tickets).where(eq(tickets.id, ticket.id));
  await syncOla(app, tx, routed);
  await ensureApproval(app, tx, routed);
  // AI 분류 추천(코드·상태 정의서 12.1). 켜져 있을 때만 같은 트랜잭션에서 큐에 넣는다.
  await autoTriage(app, tx, ticket);
}

export function idempotencyKeyOf(headers: Headers) {
  const key = headers.get("idempotency-key")?.trim() ?? "";
  if (key.length < 8 || key.length > 100) throw fail("INVALID_REQUEST");
  return key;
}

const stable = (value: unknown): string =>
  value === null || typeof value !== "object"
    ? JSON.stringify(value ?? null)
    : Array.isArray(value)
      ? `[${value.map(stable).join(",")}]`
      : `{${Object.keys(value as object)
          .sort()
          .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
          .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
          .join(",")}}`;
/** "같은 입력"의 기준. 입력 정리를 마친 본문 필드 전체의 해시다. */
export const requestHashOf = (value: unknown) => sha256(stable(value));

export type SubmissionScope = { userId: number } | { formId: number } | { widgetId: number };

/**
 * 같은 범위·같은 제출 키의 요청을 직렬화하고 이전 결과를 찾는다.
 * 있으면 그 티켓을, 같은 키에 다른 입력이면 IDEMPOTENCY_CONFLICT 를, 없으면 null 을 준다.
 */
export async function findReplay(tx: Db, scope: SubmissionScope, key: string, requestHash: string) {
  const [name, id] = Object.entries(scope)[0] as [string, number];
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${name}:${id}:${key}`}, 0))`);
  const column = "userId" in scope ? submissions.userId : "formId" in scope ? submissions.formId : submissions.widgetId;
  const [existing] = await tx
    .select({ submission: submissions, ticket: tickets })
    .from(submissions)
    .innerJoin(tickets, eq(tickets.id, submissions.ticketId))
    .where(and(eq(column, id), eq(submissions.idempotencyKey, key)));
  if (!existing) return null;
  if (existing.submission.requestHash !== requestHash) throw fail("IDEMPOTENCY_CONFLICT");
  return existing.ticket;
}

export async function recordSubmission(tx: Db, organizationId: number, scope: SubmissionScope, key: string, requestHash: string, ticketId: number) {
  await tx.insert(submissions).values({ organizationId, idempotencyKey: key, requestHash, ticketId, ...scope });
}

// ── 업로드와 첨부 ───────────────────────────────────────────────

export function assertUploadable(input: { contentType: string; sizeBytes: number }) {
  if (input.sizeBytes > MAX_FILE_BYTES) throw fail("FILE_TOO_LARGE");
  if (!CONTENT_TYPES.includes(input.contentType)) throw invalid("contentType", "NOT_ALLOWED");
}

export async function createUpload(
  app: App,
  owner: { organizationId: number; userId: number } | { organizationId: number; formId: number; claimHash: string },
  input: { fileName: string; contentType: string; sizeBytes: number },
) {
  assertUploadable(input);
  const now = app.now();
  const storageKey = `uploads/${owner.organizationId}/${randomUUID()}`;
  const signed = await app.storage.presignPut(storageKey, input.contentType, input.sizeBytes, UPLOAD_URL_SECONDS);
  const [row] = await app.db
    .insert(uploads)
    .values({
      organizationId: owner.organizationId,
      uploaderUserId: "userId" in owner ? owner.userId : null,
      formId: "formId" in owner ? owner.formId : null,
      claimHash: "claimHash" in owner ? owner.claimHash : null,
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      storageKey,
      expiresAt: new Date(now.getTime() + UPLOAD_TTL_MS),
    })
    .returning();
  return {
    uploadId: row.publicId,
    uploadUrl: signed.url,
    method: "PUT" as const,
    headers: signed.headers,
    expiresAt: iso(new Date(now.getTime() + UPLOAD_URL_SECONDS * 1000)),
  };
}

/** 파일 앞부분으로 형식을 판정한다. 선언한 형식과 다르면 false. */
export function contentMatches(contentType: string, head: Uint8Array) {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => head[index] === byte);
  switch (contentType) {
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/gif":
      return starts(0x47, 0x49, 0x46, 0x38);
    case "image/webp":
      return starts(0x52, 0x49, 0x46, 0x46) && Buffer.from(head.subarray(8, 12)).toString("latin1") === "WEBP";
    case "application/pdf":
      return starts(0x25, 0x50, 0x44, 0x46);
    case "text/plain":
    case "text/csv":
      // 글이라면 NUL 이 없고, 다른 형식의 표지로 시작하지 않는다.
      return !head.includes(0) && !starts(0x25, 0x50, 0x44, 0x46) && !starts(0x50, 0x4b, 0x03, 0x04);
    default:
      return false;
  }
}

type UploadOwner = { userId: number } | { formId: number };
type UploadItem = { uploadId: string; claim?: string };
type UploadRow = typeof uploads.$inferSelect;

/** 트랜잭션 밖에서 확인하고 복사해 둔 첨부. attachUploads 가 DB 에 확정하고 settleUploads 가 저장소를 정리한다. */
export type PreparedUploads = {
  items: UploadItem[];
  /** 확인을 통과해 최종 위치로 복사한 파일. ready 가 false 면 비어 있다. */
  files: { uploadId: number; tempKey: string; finalKey: string; etag: string }[];
  /** 확인을 통과하지 못했으면 false. 오류는 attachUploads 가 트랜잭션 안에서 던진다(재전송 판정이 먼저다). */
  ready: boolean;
  /** attachUploads 가 DB 에 기록했는지. 커밋 뒤 임시 파일을 지울지 정한다. */
  attached: boolean;
};

const usableUpload = (upload: UploadRow | undefined, item: UploadItem, owner: UploadOwner, organizationId: number, now: Date): upload is UploadRow =>
  !!upload &&
  ("userId" in owner
    ? upload.uploaderUserId === owner.userId
    : upload.formId === owner.formId && !!item.claim && upload.claimHash === sha256(item.claim)) &&
  upload.status === "pending" &&
  upload.expiresAt > now &&
  upload.organizationId === organizationId;

/**
 * 임시 업로드를 확인하고 최종 위치로 복사한다. 저장소 호출이 느려도 티켓 번호표나 티켓 행 잠금을 붙들지 않도록 트랜잭션 밖에서 부른다.
 * 실제 크기와 형식을 확인하고, 복사한 파일이 확인한 파일과 같은지(etag) 다시 본다. 확인과 복사 사이에 내용을 바꿔 올린 파일은 받지 않는다.
 * 없거나, 올리지 않았거나, 기한이 지났거나, 내 것이 아니면 ready 가 false 다.
 */
export async function prepareUploads(
  app: App,
  target: { organizationId: number; ticketPublicId: string },
  items: UploadItem[],
  owner: UploadOwner,
): Promise<PreparedUploads> {
  const prepared: PreparedUploads = { items, files: [], ready: true, attached: false };
  if (items.length === 0) return prepared;
  const refuse = async () => {
    await settleUploads(app, prepared, false);
    return { ...prepared, files: [], ready: false };
  };
  if (new Set(items.map((item) => item.uploadId)).size !== items.length || !uuid.safeParse(target.ticketPublicId).success) return refuse();
  const now = app.now();
  const rows = await app.db.select().from(uploads).where(inArray(uploads.publicId, items.map((item) => item.uploadId)));
  // 저장소를 부르기 전에 행부터 본다. 이미 붙인 업로드(같은 요청의 재전송)는 저장소를 건드리지 않고 끝난다.
  if (!items.every((item) => usableUpload(rows.find((row) => row.publicId === item.uploadId), item, owner, target.organizationId, now))) return refuse();
  try {
    for (const item of items) {
      const upload = rows.find((row) => row.publicId === item.uploadId)!;
      const stored = await app.storage.head(upload.storageKey);
      if (!stored || stored.size !== upload.sizeBytes) return refuse();
      if (!contentMatches(upload.contentType, await app.storage.readStart(upload.storageKey, 512))) return refuse();
      const finalKey = `attachments/${target.organizationId}/${target.ticketPublicId}/${randomUUID()}`;
      const copied = await app.storage.copy(upload.storageKey, finalKey);
      prepared.files.push({ uploadId: upload.id, tempKey: upload.storageKey, finalKey, etag: stored.etag });
      // 복사 결과가 etag 를 주지 않는 저장소는 복사본을 다시 조회한다.
      const copiedEtag = copied.etag || (await app.storage.head(finalKey))?.etag;
      if (!stored.etag || copiedEtag !== stored.etag) return refuse();
    }
  } catch (error) {
    await settleUploads(app, prepared, false);
    throw error;
  }
  return prepared;
}

/**
 * 확인해 둔 업로드를 티켓의 첨부로 기록한다. DB 작업만 하므로 접수·답변 트랜잭션 안에서 부른다.
 * 그 사이 다른 요청이 같은 업로드를 붙였거나 기한이 지났으면 UPLOAD_NOT_READY.
 */
export async function attachUploads(
  app: App,
  tx: Db,
  ticket: { id: number; publicId: string; organizationId: number },
  prepared: PreparedUploads,
  owner: UploadOwner,
  place: { messageId?: number; visibility?: "public" | "internal" } = {},
) {
  if (prepared.items.length === 0) return;
  if (!prepared.ready) throw fail("UPLOAD_NOT_READY");
  const now = app.now();
  const rows = await tx
    .select()
    .from(uploads)
    .where(inArray(uploads.publicId, prepared.items.map((item) => item.uploadId)))
    .for("update");
  for (const item of prepared.items) {
    const upload = rows.find((row) => row.publicId === item.uploadId);
    const file = prepared.files.find((entry) => entry.uploadId === upload?.id);
    if (!usableUpload(upload, item, owner, ticket.organizationId, now) || !file || !file.finalKey.startsWith(`attachments/${ticket.organizationId}/${ticket.publicId}/`)) {
      throw fail("UPLOAD_NOT_READY");
    }
    await tx.update(uploads).set({ status: "attached" }).where(eq(uploads.id, upload.id));
    await tx.insert(attachments).values({
      ticketId: ticket.id,
      uploadId: upload.id,
      fileName: upload.fileName,
      contentType: upload.contentType,
      sizeBytes: upload.sizeBytes,
      storageKey: file.finalKey,
      storageEtag: file.etag,
      createdBy: "userId" in owner ? owner.userId : null,
      messageId: place.messageId ?? null,
      visibility: place.visibility ?? "public",
    });
  }
  prepared.attached = true;
}

/**
 * 트랜잭션이 끝난 뒤 저장소를 정리한다. 커밋됐으면 임시 파일을, 아니면 복사해 둔 최종 파일을 지운다.
 * 롤백된 요청의 임시 파일은 그대로 남아 같은 요청을 다시 보낼 수 있다. 지우기에 실패해도 요청은 그대로 끝낸다.
 */
export async function settleUploads(app: App, prepared: PreparedUploads, committed: boolean) {
  const keep = committed && prepared.attached;
  for (const file of prepared.files) await app.storage.remove(keep ? file.tempKey : file.finalKey).catch(() => undefined);
}

/** 업로드 확인 → 트랜잭션 → 저장소 정리를 한 흐름으로 묶는다. run 은 DB 트랜잭션을 실행하고 그 안에서 attachUploads 를 부른다. */
export async function withUploads<T>(
  app: App,
  target: { organizationId: number; ticketPublicId: string },
  items: UploadItem[],
  owner: UploadOwner,
  run: (prepared: PreparedUploads) => Promise<T>,
): Promise<T> {
  const prepared = await prepareUploads(app, target, items, owner);
  let result: T;
  try {
    result = await run(prepared);
  } catch (error) {
    await settleUploads(app, prepared, false);
    throw error;
  }
  await settleUploads(app, prepared, true);
  return result;
}

// ── 포털 접수 ───────────────────────────────────────────────────

export async function createTicket(app: App, actor: Actor, input: z.infer<typeof portalTicketInput>, key: string, requestId: string) {
  // 직원 토큰은 고객사를 지정해 접수할 수 없다(API 명세 10.3).
  if (actor.token && input.customerId) await denyToken(app, actor, "create_ticket.customerId");
  let customerId: number | null = null;
  if (isCustomerRole(actor.role)) {
    if (input.customerId) throw invalid("customerId", "NOT_ALLOWED");
    const [own] = await app.db.select().from(customers).where(eq(customers.id, actor.customerId!));
    if (!own.isActive) throw fail("ACTION_NOT_ALLOWED");
    customerId = own.id;
  } else if (input.customerId) {
    if (!isStaff(actor.role)) throw invalid("customerId", "NOT_ALLOWED");
    const customer = await customerInScope(app, actor, input.customerId);
    if (!customer || !customer.isActive) throw fail("RESOURCE_NOT_FOUND");
    customerId = customer.id;
  }
  const { customerId: customerPublicId, attachments: files = [], configVersion, ...fields } = input;
  const requestHash = requestHashOf({ ...fields, customerId: customerPublicId ?? null, attachments: files.map((f) => f.uploadId) });
  const by: AuditBy = { actor, requestId };
  // 첨부는 트랜잭션 밖에서 확인·복사한다. 저장 경로에 넣을 티켓 식별값을 미리 정한다.
  const publicId = randomUUID();
  const owner = { userId: actor.userId };
  const result = await withUploads(app, { organizationId: actor.organizationId, ticketPublicId: publicId }, files, owner, (prepared) =>
    app.db.transaction(async (tx) => {
      const replay = await findReplay(tx, { userId: actor.userId }, key, requestHash);
      if (replay) return { created: false, ticketId: replay.id };
      await applyRequestRules(tx, actor.organizationId, isStaff(actor.role) ? "staff" : "portal", fields, configVersion);
      const checked = await checkTicketFields(tx, actor.organizationId, fields);
      const ticket = await insertTicket(tx, {
        ...checked,
        publicId,
        organizationId: actor.organizationId,
        customerId,
        channel: actor.token ? "api" : "portal",
        requesterUserId: actor.userId,
      });
      await attachUploads(app, tx, ticket, prepared, owner);
      await recordSubmission(tx, actor.organizationId, { userId: actor.userId }, key, requestHash, ticket.id);
      await routeNewTicket(app, tx, ticket, isCustomerRole(actor.role));
      await audit(tx, by, { action: "ticket.created", targetType: "ticket", targetId: ticket.publicId, after: { channel: ticket.channel, type: ticket.type } });
      return { created: true, ticketId: ticket.id };
    }),
  );
  return { created: result.created, ticket: await ticketDetailById(app, actor, result.ticketId) };
}

// ── 조회 ────────────────────────────────────────────────────────

const requester = alias(users, "requester");
const assignee = alias(users, "assignee");

export const CUSTOMER_STATUS = {
  new: "received",
  in_progress: "in_progress",
  waiting_for_requester: "waiting_for_you",
  resolved: "resolved",
  closed: "closed",
} as const;
export const AGE_BUCKETS = ["lt1d", "1to3d", "3to7d", "7to30d", "gte30d"] as const;
const OPEN = sql`${tickets.status} not in ('resolved', 'closed')`;

/** 접수 후 경과 구간 조건(API 명세 13.1). 운영 현황의 숫자와 같은 식을 쓴다. */
export function ageCondition(bucket: (typeof AGE_BUCKETS)[number], now: Date) {
  const hours = sql`extract(epoch from (${now.toISOString()}::timestamptz - ${tickets.createdAt})) / 3600`;
  const range: Record<string, [number, number | null]> = { lt1d: [0, 24], "1to3d": [24, 72], "3to7d": [72, 168], "7to30d": [168, 720], gte30d: [720, null] };
  const [from, to] = range[bucket];
  return to === null ? sql`${hours} >= ${from}` : sql`${hours} >= ${from} and ${hours} < ${to}`;
}

/** 조직 시간대의 그 날짜에 든 시각인지. 날짜 경계를 시각으로 바꿔 범위로 비교하므로 시각 컬럼의 인덱스를 쓴다. */
export const onLocalDate = (column: AnyColumn, timezone: string, date: string) =>
  sql`(${column} >= (${date}::date::timestamp at time zone ${timezone}) and ${column} < ((${date}::date + 1)::timestamp at time zone ${timezone}))`;

export type StaffFilters = {
  open?: boolean;
  type?: string[];
  priority?: string[];
  status?: string[];
  team?: string | null;
  assignee?: string | null;
  customer?: string | null;
  project?: string | null;
  cycle?: string | null;
  age?: string | null;
  createdOn?: string | null;
  resolvedOn?: string | null;
  drafts?: string | null;
  reopenRequested?: boolean;
  transfer?: string | null;
  sla?: string | null;
  intake?: string | null;
};

/** 아직 직원이 공개 답변을 보내지 않은 요청자·참여자의 마지막 답변. */
export const REQUESTER_REPLY_PENDING = sql`exists (
  select 1 from ticket_messages m
  where m.ticket_id = ${tickets.id} and m.visibility = 'public' and m.purpose = 'reply'
    and (m.author_user_id is null and m.via = 'email' or exists (
      select 1 from users u where u.id = m.author_user_id and u.role in ('customer', 'customer_admin', 'member')
    ))
    and not exists (
      select 1 from ticket_messages staff_message join users u on u.id = staff_message.author_user_id
      where staff_message.ticket_id = m.ticket_id and staff_message.visibility = 'public'
        and u.role in ('admin', 'agent') and staff_message.id > m.id
    )
)`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 담당자 목록과 운영 현황이 함께 쓰는 거르기 조건. 공개 식별값을 내부 ID로 바꾸고 형식을 확인한다. */
export async function staffConditions(app: App, actor: Actor, f: StaffFilters) {
  const out: SQL[] = [];
  const orgId = actor.organizationId;
  if (f.open) out.push(OPEN);
  if (f.intake === "pending") out.push(isNull(tickets.intakeReviewedAt));
  else if (f.intake === "replied") out.push(REQUESTER_REPLY_PENDING);
  else if (f.intake) throw invalid("intake", "NOT_ALLOWED");
  if (f.type?.length) {
    if (f.type.some((v) => !(TICKET_TYPES as readonly string[]).includes(v))) throw invalid("type", "NOT_ALLOWED");
    out.push(inArray(tickets.type, f.type as TicketType[]));
  }
  if (f.priority?.length) {
    if (f.priority.some((v) => !(PRIORITIES as readonly string[]).includes(v))) throw invalid("priority", "NOT_ALLOWED");
    out.push(inArray(tickets.priority, f.priority as Priority[]));
  }
  const idOf = async (table: typeof teams | typeof customers | typeof projects | typeof users, value: string, field: string) => {
    if (!uuid.safeParse(value).success) throw invalid(field, "INVALID_FORMAT");
    const scope = table === projects ? projectScope(actor) : eq(table.organizationId, orgId);
    const [row] = await app.db.select({ id: table.id }).from(table).where(and(eq(table.publicId, value), scope));
    return row?.id ?? -1;
  };
  if (f.team) out.push(f.team === "none" ? isNull(tickets.teamId) : eq(tickets.teamId, await idOf(teams, f.team, "team")));
  if (f.assignee) {
    out.push(
      f.assignee === "none"
        ? isNull(tickets.assigneeUserId)
        : eq(tickets.assigneeUserId, f.assignee === "me" ? actor.userId : await idOf(users, f.assignee, "assignee")),
    );
  }
  if (f.customer) out.push(f.customer === "none" ? isNull(tickets.customerId) : eq(tickets.customerId, await idOf(customers, f.customer, "customer")));
  if (f.project) {
    const projectId = await idOf(projects, f.project, "project");
    out.push(eq(tickets.projectId, projectId));
    if (f.cycle === "backlog") out.push(isNull(tickets.cycleId));
    else if (f.cycle) {
      if (!uuid.safeParse(f.cycle).success) throw invalid("cycle", "INVALID_FORMAT");
      const [cycle] = await app.db.select({ id: cycles.id }).from(cycles).where(and(eq(cycles.publicId, f.cycle), eq(cycles.projectId, projectId)));
      out.push(eq(tickets.cycleId, cycle?.id ?? -1));
    }
  } else if (f.cycle) throw invalid("cycle", "NOT_ALLOWED");
  if (f.age) {
    if (!(AGE_BUCKETS as readonly string[]).includes(f.age)) throw invalid("age", "NOT_ALLOWED");
    out.push(ageCondition(f.age as (typeof AGE_BUCKETS)[number], app.now()));
  }
  if (f.createdOn || f.resolvedOn) {
    const [org] = await app.db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, orgId));
    if (f.createdOn) {
      if (!DATE.test(f.createdOn)) throw invalid("createdOn", "INVALID_FORMAT");
      out.push(onLocalDate(tickets.createdAt, org.timezone, f.createdOn));
    }
    if (f.resolvedOn) {
      if (!DATE.test(f.resolvedOn)) throw invalid("resolvedOn", "INVALID_FORMAT");
      out.push(onLocalDate(tickets.resolvedAt, org.timezone, f.resolvedOn));
    }
  }
  if (f.drafts) {
    if (f.drafts !== "pending") throw invalid("drafts", "NOT_ALLOWED");
    out.push(sql`exists (select 1 from ${replyDrafts} where ${replyDrafts.ticketId} = ${tickets.id} and ${replyDrafts.status} = 'pending')`);
  }
  if (f.reopenRequested) out.push(isNotNull(tickets.reopenRequestedAt));
  if (f.transfer) {
    if (f.transfer !== "attention") throw invalid("transfer", "NOT_ALLOWED");
    out.push(TRANSFER_ATTENTION);
  }
  if (f.sla) {
    if (f.sla !== "warning" && f.sla !== "breached") throw invalid("sla", "NOT_ALLOWED");
    out.push(slaCondition(f.sla, app.now()));
  }
  return out;
}

export async function listTickets(
  app: App,
  actor: Actor,
  query: {
    scope: string | null;
    channel: string[];
    query: string | null;
    status: string[];
    limit: number;
    cursor: string | null;
    sort?: string | null;
    filters?: StaffFilters;
  },
) {
  const scope = query.scope ?? "mine";
  if (!["mine", "company", "all"].includes(scope)) throw invalid("scope", "NOT_ALLOWED");
  if (scope === "company" && actor.role !== "customer_admin") throw fail("ACTION_NOT_ALLOWED");
  if (scope === "all" && !isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  if (query.channel.length && scope !== "all") throw invalid("channel", "NOT_ALLOWED");
  if (query.channel.some((c) => !(CHANNELS as readonly string[]).includes(c))) throw invalid("channel", "NOT_ALLOWED");
  if (query.status.some((s) => !(TICKET_STATUSES as readonly string[]).includes(s))) throw invalid("status", "NOT_ALLOWED");
  const sort = query.sort ?? "updated";
  if (!["updated", "oldest"].includes(sort)) throw invalid("sort", "NOT_ALLOWED");
  const filters = query.filters ?? {};
  const hasStaffFilter = Object.values(filters).some((v) => (Array.isArray(v) ? v.length > 0 : !!v));
  if (hasStaffFilter && scope !== "all") throw fail("ACTION_NOT_ALLOWED");

  const conditions = [await ticketScope(app.db, actor)];
  if (scope === "mine") {
    conditions.push(
      sql`exists (select 1 from ${ticketParticipants} where ${ticketParticipants.ticketId} = ${tickets.id} and ${ticketParticipants.userId} = ${actor.userId})`,
    );
  }
  if (query.channel.length) conditions.push(inArray(tickets.channel, query.channel as Channel[]));
  if (query.status.length) conditions.push(inArray(tickets.status, query.status as TicketStatus[]));
  if (query.query) {
    const term = query.query.trim();
    if (term.length < 2) throw invalid("query", "TOO_SHORT");
    const number = term.match(/^(?:TKT-)?(\d{1,9})$/i)?.[1];
    const title = ilike(tickets.title, `%${term.replace(/[\\%_]/g, "\\$&")}%`);
    conditions.push(number ? or(eq(tickets.number, Number(number)), title)! : title);
  }
  if (hasStaffFilter) conditions.push(...(await staffConditions(app, actor, filters)));
  const sortColumn = sort === "oldest" ? tickets.createdAt : tickets.updatedAt;
  const direction = sort === "oldest" ? "asc" : "desc";
  const rows = await app.db
    .select({
      // 목록에 쓰는 칸만 읽는다. 본문·추가 항목 같은 큰 칸은 상세에서만 읽는다.
      ticket: {
        publicId: tickets.publicId,
        number: tickets.number,
        title: tickets.title,
        type: tickets.type,
        status: tickets.status,
        version: tickets.version,
        channel: tickets.channel,
        priority: tickets.priority,
        urgency: tickets.urgency,
        impact: tickets.impact,
        waitingSince: tickets.waitingSince,
        reopenRequestedAt: tickets.reopenRequestedAt,
        intakeReviewedAt: tickets.intakeReviewedAt,
        createdAt: tickets.createdAt,
        updatedAt: tickets.updatedAt,
      },
      requesterName: requester.name,
      assigneeRow: { id: assignee.publicId, name: assignee.name },
      teamRow: { id: teams.publicId, name: teams.name },
      projectRow: { id: projects.publicId, name: projects.name },
      customer: { id: customers.publicId, name: customers.name },
      pendingDrafts: sql<number>`(select count(*)::int from ${replyDrafts} where ${replyDrafts.ticketId} = ${tickets.id} and ${replyDrafts.status} = 'pending')`,
      cursorTime: cursorTime(sortColumn),
      cursorId: tickets.id,
    })
    .from(tickets)
    .leftJoin(requester, eq(requester.id, tickets.requesterUserId))
    .leftJoin(assignee, eq(assignee.id, tickets.assigneeUserId))
    .leftJoin(teams, eq(teams.id, tickets.teamId))
    .leftJoin(projects, eq(projects.id, tickets.projectId))
    .leftJoin(customers, eq(customers.id, tickets.customerId))
    .where(and(...conditions, afterCursor(app.env.AUTH_SECRET, query.cursor, sortColumn, tickets.id, direction)))
    .orderBy(...(direction === "asc" ? [asc(sortColumn), asc(tickets.id)] : [desc(sortColumn), desc(tickets.id)]))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  const staff = isStaff(actor.role);
  return {
    items: page.items.map(({ ticket, requesterName, customer, assigneeRow, teamRow, projectRow, pendingDrafts }) => ({
      id: ticket.publicId,
      number: ticketNumber(ticket.number),
      title: ticket.title,
      type: ticket.type,
      status: ticket.status,
      customerStatus: CUSTOMER_STATUS[ticket.status],
      ...(staff ? { version: ticket.version } : {}),
      ...(scope !== "mine" ? { requester: requesterName ? { name: requesterName } : null } : {}),
      ...(staff
        ? {
            channel: ticket.channel,
            customer: customer?.id ? customer : null,
            priority: ticket.priority,
            urgency: ticket.urgency,
            impact: ticket.impact,
            team: teamRow?.id ? teamRow : null,
            assignee: assigneeRow?.id ? assigneeRow : null,
            project: projectRow?.id ? projectRow : null,
            waitingSince: iso(ticket.waitingSince),
            reopenRequested: !!ticket.reopenRequestedAt,
            pendingDrafts,
            intakeReviewedAt: iso(ticket.intakeReviewedAt),
          }
        : {}),
      createdAt: iso(ticket.createdAt),
      updatedAt: iso(ticket.updatedAt),
    })),
    nextCursor: page.nextCursor,
  };
}

type Ticket = typeof tickets.$inferSelect;

/** 요청자 쪽(요청자·참여자·그 고객사의 고객사 관리자)인지. */
export async function isRequesterSide(db: Db, actor: Actor, ticket: Ticket) {
  if (actor.role === "customer_admin" && ticket.customerId === actor.customerId) return true;
  const [row] = await db
    .select({ id: ticketParticipants.userId })
    .from(ticketParticipants)
    .where(and(eq(ticketParticipants.ticketId, ticket.id), eq(ticketParticipants.userId, actor.userId)));
  return !!row;
}

/** 지금 이 사람이 할 수 있는 동작(코드·상태 정의서 9.3, FSD §8). 화면이 버튼을 고르고 서버도 같은 규칙으로 막는다. */
export function actionsFor(actor: Actor, ticket: Ticket, ctx: { requesterSide: boolean; reopenWindowOpen: boolean }) {
  const can: string[] = [];
  const staff = isStaff(actor.role);
  const owner = isOwner(actor, ticket) && !!ticket.assigneeUserId;
  const s = ticket.status;
  if (staff) {
    can.push("note");
    if (s !== "closed") can.push("reply", "edit", "log_time", "add_participant");
    if (s === "new") can.push("start");
    if (s === "in_progress") can.push("wait");
    if (s === "waiting_for_requester") can.push("resume");
    if (owner && (s === "in_progress" || s === "waiting_for_requester")) can.push("resolve");
    if (owner && s === "resolved") can.push("close", "reopen");
    if (owner && s === "closed") can.push("reopen");
    if (owner && s === "closed" && ticket.reopenRequestedAt) can.push("dismiss_reopen_request");
  } else if (ctx.requesterSide) {
    if (s !== "closed" || ctx.reopenWindowOpen) can.push("reply");
    if (s !== "closed") can.push("add_participant");
    if (s === "resolved") can.push("confirm", "reopen");
  }
  if (actor.token) {
    const allowed = isStaff(actor.role) ? ["note", "edit", "log_time", "start", "wait"] : ["reply", "confirm", "reopen"];
    return can.filter((c) => allowed.includes(c));
  }
  return [...new Set(can)];
}

const STAFF_NAME_FOR_CUSTOMERS = "지원팀";
const CLOSE_REASON_TEXT = { confirmed: "요청자 확인", staff_closed: "담당자 종료", no_response: "요청자 무응답" } as const;

/** 배포 없는 처분 요약(API 명세 22.2). 해결형은 already_fixed·config_change. */
export function dispositionView(row: typeof ticketDispositions.$inferSelect, decidedByName: string) {
  return {
    id: row.publicId,
    reason: row.reason,
    category: row.reason === "already_fixed" || row.reason === "config_change" ? ("resolving" as const) : ("closing" as const),
    decidedBy: { name: decidedByName },
    decidedAt: iso(row.decidedAt),
  };
}

function summarizeWork(
  ticket: Ticket,
  now: Date,
  closedFromResolved: boolean,
  entries: { phase: TicketWorkPhase | null; minutes: number }[],
): TicketWorkSummary {
  const totals = new Map<TicketWorkPhase | null, number>();
  for (const { phase, minutes } of entries) totals.set(phase, (totals.get(phase) ?? 0) + minutes);
  const byPhase = [...TICKET_WORK_PHASES, null].flatMap((phase) => {
    const minutes = totals.get(phase);
    return minutes === undefined ? [] : [{ phase, minutes }];
  });
  return {
    totalMinutes: byPhase.reduce((total, { minutes }) => total + minutes, 0),
    byPhase,
    ...ticketElapsed(ticket, now, closedFromResolved),
  };
}

export async function detailOf(app: App, actor: Actor, ticket: Ticket) {
  const staff = isStaff(actor.role);
  const [org] = await app.db.select().from(organizations).where(eq(organizations.id, ticket.organizationId));
  const [customer] = ticket.customerId ? await app.db.select().from(customers).where(eq(customers.id, ticket.customerId)) : [];
  const [subtype] = ticket.subtypeId ? await app.db.select().from(serviceSubtypes).where(eq(serviceSubtypes.id, ticket.subtypeId)) : [];
  const [requesterRow] = ticket.requesterUserId ? await app.db.select().from(users).where(eq(users.id, ticket.requesterUserId)) : [];
  const files = await app.db
    .select()
    .from(attachments)
    .where(and(eq(attachments.ticketId, ticket.id), staff ? undefined : eq(attachments.visibility, "public")))
    .orderBy(asc(attachments.id));
  const fileView = (file: typeof attachments.$inferSelect) => ({ id: file.publicId, fileName: file.fileName, contentType: file.contentType, sizeBytes: file.sizeBytes });
  const events = await app.db
    .select({ event: ticketEvents, actorName: users.name, actorRole: users.role })
    .from(ticketEvents)
    .leftJoin(users, eq(users.id, ticketEvents.actorUserId))
    .where(and(eq(ticketEvents.ticketId, ticket.id), staff ? undefined : eq(ticketEvents.isPublic, true)))
    .orderBy(asc(ticketEvents.occurredAt), asc(ticketEvents.id));
  const messages = await app.db
    .select({ message: ticketMessages, authorName: users.name, authorRole: users.role })
    .from(ticketMessages)
    .leftJoin(users, eq(users.id, ticketMessages.authorUserId))
    .where(and(eq(ticketMessages.ticketId, ticket.id), staff ? undefined : eq(ticketMessages.visibility, "public")))
    .orderBy(asc(ticketMessages.createdAt), asc(ticketMessages.id));
  const participantRows = await app.db
    .select({ p: ticketParticipants, user: users })
    .from(ticketParticipants)
    .innerJoin(users, eq(users.id, ticketParticipants.userId))
    .where(eq(ticketParticipants.ticketId, ticket.id))
    .orderBy(asc(ticketParticipants.addedAt));
  const requesterSide = staff ? false : await isRequesterSide(app.db, actor, ticket);
  const now = app.now();
  // 바로 종료된 티켓의 resolvedAt에는 이전 해결 시각이나 DB 제약을 위한 시각이 남을 수 있다.
  const lastStatusChange = events.findLast(({ event }) => event.isPublic && event.kind === "status_changed")?.event;
  const closing = lastStatusChange?.detail as { from?: TicketStatus; to?: TicketStatus } | undefined;
  const closedFromResolved = ticket.status === "closed" && closing?.from === "resolved" && closing.to === "closed";
  const canSurvey = ticket.status === "closed" && ticket.closeReason === "confirmed" && ticket.requesterUserId === actor.userId;
  const [satisfaction] = staff || canSurvey ? await app.db.select({ rating: ticketSatisfaction.rating, comment: ticketSatisfaction.comment })
    .from(ticketSatisfaction).where(and(eq(ticketSatisfaction.ticketId, ticket.id), eq(ticketSatisfaction.reopenCount, ticket.reopenCount))) : [];
  const reopenWindowOpen =
    ticket.status === "closed" && !!ticket.closedAt && now.getTime() - ticket.closedAt.getTime() <= org.reopenRequestDays * 86_400_000;
  const nameFor = (name: string | null, role: string | null, userId: number | null) => {
    if (!name) return null;
    const isMe = userId === actor.userId;
    // 고객에게는 직원 이름을 보이지 않는다(FSD §8 고객에게 보이는 것).
    if (!staff && (role === "admin" || role === "agent")) return { name: STAFF_NAME_FOR_CUSTOMERS, isMe };
    return { name, isMe };
  };
  const publishedRelease = await publishedReleaseOf(app.db, ticket.id);
  const base = {
    id: ticket.publicId,
    number: ticketNumber(ticket.number),
    title: ticket.title,
    body: ticket.body,
    type: ticket.type,
    subtype: subtype ? { code: subtype.code, name: subtype.name } : null,
    environment: ticket.environment,
    reproSteps: ticket.reproSteps,
    expectedResult: ticket.expectedResult,
    doneCriteria: ticket.doneCriteria,
    status: ticket.status,
    customerStatus: CUSTOMER_STATUS[ticket.status],
    version: ticket.version,
    customer: customer ? { id: customer.publicId, name: customer.name } : null,
    requester: requesterRow ? { name: requesterRow.name, isMe: requesterRow.id === actor.userId } : null,
    attachments: files.filter((f) => !f.messageId).map(fileView),
    messages: messages.map(({ message, authorName, authorRole }) => ({
      id: message.publicId,
      visibility: message.visibility,
      purpose: message.purpose,
      body: message.body,
      author: nameFor(authorName, authorRole, message.authorUserId),
      attachments: files.filter((f) => f.messageId === message.id).map(fileView),
      ...(staff ? { via: message.via } : {}),
      createdAt: iso(message.createdAt),
    })),
    participants: participantRows.map(({ p, user }) => ({
      id: user.publicId,
      name: nameFor(user.name, user.role, user.id)?.name ?? user.name,
      role: p.role,
      ...(staff ? { email: user.email } : {}),
      removable: p.role !== "requester" && (staff || p.addedBy === actor.userId),
    })),
    timeline: events.map(({ event, actorName, actorRole }) => ({
      kind: event.kind,
      occurredAt: iso(event.occurredAt),
      actor: nameFor(actorName, actorRole, event.actorUserId),
      ...(staff
        ? { detail: event.detail }
        : event.kind === "status_changed"
          ? {
              detail: {
                from: CUSTOMER_STATUS[(event.detail as { from: TicketStatus }).from],
                to: CUSTOMER_STATUS[(event.detail as { to: TicketStatus }).to],
              },
            }
          : {}),
    })),
    closeReason: ticket.closeReason,
    releasedVersion: ticket.releasedVersion,
    releaseUpdate: publishedRelease?.publicUpdate ?? null,
    can: actionsFor(actor, ticket, { requesterSide, reopenWindowOpen }),
    ...(canSurvey || staff ? { satisfaction: satisfaction ?? null } : {}),
    createdAt: iso(ticket.createdAt),
    updatedAt: iso(ticket.updatedAt),
  };
  if (!staff) {
    const totals = await app.db
      .select({ phase: timeEntries.phase, minutes: sql<number>`sum(${timeEntries.minutes})::int` })
      .from(timeEntries)
      .where(and(eq(timeEntries.ticketId, ticket.id), isNull(timeEntries.voidedAt)))
      .groupBy(timeEntries.phase);
    return {
      ...base,
      can: !actor.token && await canAccessApproval(app.db, actor, ticket.id) ? [...base.can, "view_approval"] : base.can,
      closeReasonText: ticket.closeReason ? CLOSE_REASON_TEXT[ticket.closeReason] : null,
      times: { resolvedAt: iso(ticket.resolvedAt), closedAt: iso(ticket.closedAt) },
      workSummary: summarizeWork(ticket, now, closedFromResolved, totals),
    };
  }
  // 담당자·관리자에게만 주는 칸. 고객용 응답에는 회신 이메일, 접수 경로, 분류, 내부 메모가 없다.
  const [team] = ticket.teamId ? await app.db.select().from(teams).where(eq(teams.id, ticket.teamId)) : [];
  const [assigneeUser] = ticket.assigneeUserId ? await app.db.select().from(users).where(eq(users.id, ticket.assigneeUserId)) : [];
  const visibleProject = projectScope(actor);
  const [project] = ticket.projectId ? await app.db.select().from(projects).where(and(eq(projects.id, ticket.projectId), visibleProject)) : [];
  const [cycle] = project && ticket.cycleId ? await app.db.select().from(cycles).where(eq(cycles.id, ticket.cycleId)) : [];
  const [task] = project && ticket.taskId ? await app.db.select().from(tasks).where(eq(tasks.id, ticket.taskId)) : [];
  const childTasks = project ? await app.db.select({ id: tasks.publicId, title: tasks.title, status: tasks.status })
    .from(tasks).where(eq(tasks.parentTicketId, ticket.id)).orderBy(asc(tasks.id)) : [];
  const intakeProjects = !actor.token && ticket.customerId && !ticket.projectId ? await app.db.select({ id: projects.publicId })
    .from(customerProjects).innerJoin(projects, eq(projects.id, customerProjects.projectId))
    .where(and(eq(customerProjects.customerId, ticket.customerId), eq(projects.isActive, true), visibleProject)) : [];
  const drafts = await app.db
    .select({ draft: replyDrafts, authorName: users.name })
    .from(replyDrafts)
    .innerJoin(users, eq(users.id, replyDrafts.createdBy))
    .where(and(eq(replyDrafts.ticketId, ticket.id), eq(replyDrafts.status, "pending")))
    .orderBy(asc(replyDrafts.createdAt));
  const entries = await app.db
    .select({ entry: timeEntries, userName: users.name, userPublicId: users.publicId })
    .from(timeEntries)
    .innerJoin(users, eq(users.id, timeEntries.userId))
    .where(eq(timeEntries.ticketId, ticket.id))
    .orderBy(desc(timeEntries.workDate), desc(timeEntries.id));
  const seconds = (from: Date | null, to: Date | null) => (from && to ? Math.round((to.getTime() - from.getTime()) / 1000) : null);
  // GitHub 이관(API 명세 14.5). 이관이 끝나지 않았으면 해결을 막는다(코드·상태 정의서 10.3).
  const { development, canTransfer } = await developmentOf(app, actor, ticket);
  const blocked = development.resolutionPath === "pending" || (development.changeSet !== null && !development.changeSet.ready.deploy);
  // 사전 승인 대기·거절이면 처리 시작과 이관을, 중복 티켓이면 이관을 막는다(코드·상태 정의서 18.1, 18.5).
  const approvalBlocked = await assertApproved(app.db, ticket.id).then(
    () => false,
    () => true,
  );
  const duplicate = !!(await primaryOf(app.db, ticket.id));
  const canPublish = isOwner(actor, ticket) && !approvalBlocked && !duplicate && development.changeSet?.ready.deploy;
  const can = [
    ...base.can.filter((a) => !(a === "resolve" && blocked) && !(a === "start" && approvalBlocked)),
    ...(canTransfer && !approvalBlocked && !duplicate ? ["transfer"] : []),
    ...(canPublish ? ["publish_release"] : []),
    ...(canPublish && publishedRelease?.changeSetVersion === ticket.changeSetVersion ? ["edit_release"] : []),
    ...(project?.isActive && base.can.includes("edit") && await canWriteProject(app.db, actor, project.id) ? ["link_project_work"] : []),
  ];
  const [lastDisposition] = await app.db
    .select({ row: ticketDispositions, name: users.name })
    .from(ticketDispositions)
    .innerJoin(users, eq(users.id, ticketDispositions.decidedBy))
    .where(eq(ticketDispositions.ticketId, ticket.id))
    .orderBy(desc(ticketDispositions.decidedAt), desc(ticketDispositions.id))
    .limit(1);
  return {
    ...base,
    can,
    development,
    disposition: lastDisposition ? dispositionView(lastDisposition.row, lastDisposition.name) : null,
    channel: ticket.channel,
    requesterContact: ticket.requesterContact,
    replyEmail: ticket.replyEmail,
    classification: { urgency: ticket.urgency, impact: ticket.impact, priority: ticket.priority },
    sla: await slaSummary(app.db, ticket.id, app.now()),
    team: team ? { id: team.publicId, name: team.name } : null,
    assignee: assigneeUser ? { id: assigneeUser.publicId, name: assigneeUser.name } : null,
    project: project ? { id: project.publicId, name: project.name } : null,
    ...(!actor.token ? { intakeProjectIds: intakeProjects.map(({ id }) => id) } : {}),
    cycle: cycle ? { id: cycle.publicId, number: cycle.number, status: cycle.status } : null,
    task: task ? { id: task.publicId, title: task.title, status: task.status } : null,
    childTasks,
    estimatedMinutes: ticket.estimatedMinutes,
    intakeReviewedAt: iso(ticket.intakeReviewedAt),
    times: {
      firstAssignedAt: iso(ticket.firstAssignedAt),
      startedAt: iso(ticket.startedAt),
      firstResponseAt: iso(ticket.firstResponseAt),
      resolvedAt: iso(ticket.resolvedAt),
      closedAt: iso(ticket.closedAt),
      waitingSince: iso(ticket.waitingSince),
      waitingSeconds: ticket.waitingSeconds,
      timeSpentMinutes: ticket.timeSpentMinutes,
      firstResponseSeconds: seconds(ticket.createdAt, ticket.firstResponseAt),
      resolutionSeconds: seconds(ticket.createdAt, ticket.resolvedAt),
    },
    workSummary: summarizeWork(ticket, now, closedFromResolved, entries.filter(({ entry }) => !entry.voidedAt).map(({ entry }) => entry)),
    reopenCount: ticket.reopenCount,
    reopenRequestedAt: iso(ticket.reopenRequestedAt),
    drafts: drafts.map(({ draft, authorName }) => ({ id: draft.publicId, body: draft.body, author: { name: authorName }, viaToken: !!draft.apiTokenId, createdAt: iso(draft.createdAt) })),
    timeEntries: entries.map(({ entry, userName, userPublicId }) => ({
      id: entry.publicId,
      workDate: entry.workDate,
      minutes: entry.minutes,
      phase: entry.phase,
      note: entry.note,
      user: { id: userPublicId, name: userName },
      editable: !entry.voidedAt && (entry.userId === actor.userId || actor.role === "admin"),
      voidedAt: iso(entry.voidedAt),
      createdAt: iso(entry.createdAt),
    })),
  };
}

export type TicketDetail = Awaited<ReturnType<typeof detailOf>>;

export async function getTicket(app: App, actor: Actor, ref: { publicId: string } | { number: number }) {
  const where = "publicId" in ref ? eq(tickets.publicId, ref.publicId) : eq(tickets.number, ref.number);
  return detailOf(app, actor, await findVisible(app, actor, where));
}

export const ticketDetailById = async (app: App, actor: Actor, id: number) => detailOf(app, actor, await findVisible(app, actor, eq(tickets.id, id)));

/** 첨부가 속한 티켓의 조회 범위와 첨부의 공개 범위를 함께 확인하고 짧은 내려받기 주소를 준다. */
export async function attachmentUrl(app: App, actor: Actor, publicId: string) {
  const [file] = await app.db.select().from(attachments).where(eq(attachments.publicId, publicId));
  if (!file || (file.visibility === "internal" && !isStaff(actor.role))) throw fail("RESOURCE_NOT_FOUND");
  await findVisible(app, actor, eq(tickets.id, file.ticketId));
  return app.storage.presignGet(file.storageKey, file.fileName, DOWNLOAD_URL_SECONDS);
}

export async function ticketOptions(app: App, actor: Actor) {
  let selectable: { id: string; name: string }[] = [];
  // 토큰으로는 고객사를 지정해 접수할 수 없으므로 목록도 주지 않는다.
  if (isStaff(actor.role) && !actor.token) {
    const scope = await staffCustomerScope(app.db, actor);
    selectable = await app.db
      .select({ id: customers.publicId, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.organizationId, actor.organizationId),
          eq(customers.isActive, true),
          scope === "all" ? undefined : scope.length ? inArray(customers.id, scope) : sql`false`,
        ),
      )
      .orderBy(asc(customers.name));
  }
  return {
    types: [...TICKET_TYPES],
    subtypes: await activeSubtypes(app.db, actor.organizationId),
    customers: selectable,
    limits: LIMITS_VIEW,
    ...(isStaff(actor.role) && !actor.token ? { staff: await staffOptions(app, actor) } : {}),
    ...(actor.token
      ? {
          account: { name: actor.name, role: actor.role },
          token: { name: actor.token.name, scopes: actor.token.scopes, expiresAt: iso(actor.token.expiresAt) },
        }
      : {}),
  };
}

/**
 * 담당자 화면의 선택지(API 명세 13.3): 활성 팀과 구성원, 배정·멘션할 수 있는 직원, 활성 프로젝트와 진행 중 주기.
 * 화면 세션에만 준다(토큰 응답의 모양은 바꾸지 않는다).
 */
async function staffOptions(app: App, actor: Actor) {
  const activeTeams = await app.db
    .select()
    .from(teams)
    .where(and(eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true)))
    .orderBy(asc(teams.name));
  const members = await app.db.execute<{ team_id: string; public_id: string }>(
    sql`select tm.team_id, u.public_id from team_members tm join users u on u.id = tm.user_id where tm.organization_id = ${actor.organizationId} and u.status = 'active'`,
  );
  const people = await app.db
    .select({ id: users.publicId, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.organizationId, actor.organizationId), eq(users.status, "active"), eq(users.isServiceAccount, false), inArray(users.role, ["admin", "agent"])))
    .orderBy(asc(users.name));
  const activeProjects = await app.db
    .select({ id: projects.publicId, name: projects.name, cycleId: cycles.publicId, cycleNumber: cycles.number })
    .from(projects)
    .leftJoin(cycles, and(eq(cycles.projectId, projects.id), eq(cycles.status, "open")))
    .where(and(projectScope(actor), eq(projects.isActive, true)))
    .orderBy(asc(projects.name));
  return {
    teams: activeTeams.map((team) => ({
      id: team.publicId,
      name: team.name,
      memberIds: members.rows.filter((m) => Number(m.team_id) === team.id).map((m) => m.public_id),
    })),
    people,
    projects: activeProjects.map((p) => ({ id: p.id, name: p.name, cycle: p.cycleId ? { id: p.cycleId, number: p.cycleNumber! } : null })),
  };
}
