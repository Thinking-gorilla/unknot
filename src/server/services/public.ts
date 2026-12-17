import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { customers, projects, requestForms, widgets } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { email, optionalEmail, text, uuid } from "../http/input";
import { randomToken, sha256 } from "../security/keys";
import { audit } from "./audit";
import { applyRequestRules, publicTypes } from "./request-config";
import { countHit, enforceLimit } from "./rate-limit";
import {
  activeSubtypes,
  attachUploads,
  checkTicketFields,
  createUpload,
  findReplay,
  insertTicket,
  routeNewTicket,
  LIMITS_VIEW,
  MAX_ATTACHMENTS,
  recordSubmission,
  requestHashOf,
  ticketFieldShape,
  ticketNumber,

} from "./tickets";

const { type, ...restFields } = ticketFieldShape;
export const publicSubmissionInput = z.strictObject({
  ...restFields,
  type: type.nullish(),
  botToken: text(4096),
  formVersion: z.number().int().min(1),
  email,
  attachments: z.array(z.strictObject({ uploadId: uuid, claim: text(200) })).max(MAX_ATTACHMENTS).optional(),
});
export const widgetSubmissionInput = z.strictObject({ ...ticketFieldShape, botToken: text(4096), email: optionalEmail });

type Meta = { source: string; requestId: string };

/** 없는 양식과 비활성 양식은 똑같이 없는 것으로 본다. 고객사가 비활성이면 새 접수를 받지 않는다. */
async function activeForm(app: App, slug: string) {
  const [row] = await app.db
    .select({ form: requestForms, customerActive: customers.isActive })
    .from(requestForms)
    .leftJoin(customers, eq(customers.id, requestForms.customerId))
    .where(eq(requestForms.slug, slug));
  if (!row || !row.form.isActive || row.customerActive === false) throw fail("RESOURCE_NOT_FOUND");
  return row.form;
}

export async function getPublicForm(app: App, slug: string) {
  const form = await activeForm(app, slug);
  return {
    name: form.name,
    version: form.version,
    fixedType: form.fixedType,
    // 공개 범위가 public이고 켜진 유형만(코드·상태 정의서 17.1).
    ...(await (async () => {
      const allowed = await publicTypes(app.db, form.organizationId);
      const types = form.fixedType ? allowed.types.filter((t) => t === form.fixedType) : allowed.types;
      return { types, requiredFields: Object.fromEntries(types.map((t) => [t, allowed.requiredFields[t]])), allowedFields: Object.fromEntries(types.map((t) => [t, allowed.allowedFields[t]])), conditionalFields: Object.fromEntries(types.map((t) => [t, allowed.conditionalFields[t]])) };
    })()),
    subtypes: await activeSubtypes(app.db, form.organizationId),
    limits: LIMITS_VIEW,
    botCheck: { provider: "turnstile", siteKey: app.botCheck.siteKey },
  };
}

/** 한 발신지 10분에 10개, 한 양식 1시간에 200개까지 주소를 발급한다. */
export async function createPublicUpload(app: App, slug: string, input: { fileName: string; contentType: string; sizeBytes: number }, meta: Meta) {
  await enforceLimit(app.db, app.env.AUTH_SECRET, "public_upload_source", meta.source, app.now());
  const form = await activeForm(app, slug);
  await enforceLimit(app.db, app.env.AUTH_SECRET, "public_upload_form", String(form.id), app.now());
  const claim = `u_${randomToken(24)}`;
  const upload = await createUpload(app, { organizationId: form.organizationId, formId: form.id, claimHash: sha256(claim) }, input);
  return { ...upload, claim };
}

const receipt = (ticket: { number: number; createdAt: Date }) => ({
  receiptNumber: ticketNumber(ticket.number),
  submittedAt: ticket.createdAt.toISOString(),
});

/**
 * 공개 양식 제출. 검사 순서: 발신지 한도 → 양식 활성 → 제출 키 재전송 여부 → 봇 방지 검증 → 양식 한도 → 입력 검증 → 저장.
 * 양식 한도는 봇 방지 검증을 통과한 제출만 센다.
 */
export async function submitPublicForm(app: App, slug: string, input: z.infer<typeof publicSubmissionInput>, key: string, meta: Meta) {
  await enforceLimit(app.db, app.env.AUTH_SECRET, "public_form_source", meta.source, app.now());
  const form = await activeForm(app, slug);
  const { botToken, formVersion, attachments: files = [], email: replyEmail, type: givenType, ...rest } = input;
  const requestHash = requestHashOf({ ...rest, type: givenType ?? null, email: replyEmail, attachments: files.map((f) => f.uploadId) });
  return app.db.transaction(async (tx) => {
    const replay = await findReplay(tx, { formId: form.id }, key, requestHash);
    if (replay) return { created: false, body: receipt(replay) };
    const ok = await app.botCheck.verify(botToken, { binding: slug, hostname: new URL(app.env.APP_URL).hostname, source: meta.source });
    if (!ok) throw fail("BOT_CHECK_FAILED");
    const { allowed, retryAt } = await countHit(tx, app.env.AUTH_SECRET, "public_form", String(form.id), app.now());
    if (!allowed) throw fail("RATE_LIMITED", { retryAt });
    if (formVersion !== form.version) throw fail("VERSION_CONFLICT");
    if (form.fixedType ? givenType && givenType !== form.fixedType : !givenType) {
      throw invalid("type", form.fixedType ? "NOT_ALLOWED" : "REQUIRED");
    }
    const typed = { ...rest, type: form.fixedType ?? givenType! };
    await applyRequestRules(tx, form.organizationId, "public", typed);
    const checked = await checkTicketFields(tx, form.organizationId, typed);
    const ticket = await insertTicket(tx, {
      ...checked,
      organizationId: form.organizationId,
      customerId: form.customerId,
      channel: "public_form",
      formId: form.id,
      requesterUserId: null,
      replyEmail,
    });
    await attachUploads(app, tx, ticket, files, { formId: form.id });
    await recordSubmission(tx, form.organizationId, { formId: form.id }, key, requestHash, ticket.id);
    await routeNewTicket(app, tx, ticket);
    await audit(
      tx,
      { system: true, organizationId: form.organizationId, requestId: meta.requestId },
      { action: "ticket.created", targetType: "ticket", targetId: ticket.publicId, after: { channel: "public_form", type: ticket.type } },
    );
    return { created: true, body: receipt(ticket) };
  });
}

// ── 고객사 위젯 ─────────────────────────────────────────────────

/** 공개 키로 위젯을 찾는다. 없거나, 위젯·프로젝트·고객사·양식 가운데 하나라도 비활성이면 404, 허용하지 않은 출처면 403. */
export async function resolveWidget(app: App, key: string, origin: string | null) {
  const [row] = await app.db
    .select({ widget: widgets, form: requestForms, projectActive: projects.isActive, customerActive: customers.isActive })
    .from(widgets)
    .innerJoin(projects, eq(projects.id, widgets.projectId))
    .innerJoin(customers, eq(customers.id, widgets.customerId))
    .innerJoin(requestForms, eq(requestForms.id, widgets.formId))
    .where(and(eq(widgets.publicKey, key)));
  if (!row || !row.widget.isActive || !row.projectActive || !row.customerActive || !row.form.isActive) throw fail("RESOURCE_NOT_FOUND");
  // 스킴·호스트·포트 전체로 비교한다.
  if (!origin || !row.widget.allowedOrigins.includes(origin)) throw fail("WIDGET_ORIGIN_DENIED");
  return { widget: row.widget, form: row.form, origin };
}

export async function getWidgetConfig(app: App, key: string, origin: string | null) {
  const { widget, form } = await resolveWidget(app, key, origin);
  const rules = await publicTypes(app.db, widget.organizationId);
  const types = form.fixedType ? rules.types.filter((type) => type === form.fixedType) : rules.types;
  return {
    types,
    requiredFields: Object.fromEntries(types.map((t) => [t, rules.requiredFields[t]])),
    conditionalFields: Object.fromEntries(types.map((t) => [t, rules.conditionalFields[t]])),
    subtypes: await activeSubtypes(app.db, widget.organizationId),
    botSiteKey: app.botCheck.siteKey,
    version: widget.version,
  };
}

export async function submitWidget(app: App, key: string, origin: string | null, input: z.infer<typeof widgetSubmissionInput>, idempotencyKey: string, meta: Meta) {
  await enforceLimit(app.db, app.env.AUTH_SECRET, "widget_source", meta.source, app.now());
  const { widget, form } = await resolveWidget(app, key, origin);
  const { botToken, email: replyEmail, ...fields } = input;
  const requestHash = requestHashOf({ ...fields, email: replyEmail ?? null });
  return app.db.transaction(async (tx) => {
    const replay = await findReplay(tx, { widgetId: widget.id }, idempotencyKey, requestHash);
    const answer = (ticket: { number: number; createdAt: Date; replyEmail: string | null }) => ({ ...receipt(ticket), canReceiveReply: ticket.replyEmail !== null });
    if (replay) return { created: false, body: answer(replay) };
    // 봇 방지 값은 그 위젯의 공개 키와 요청 출처의 호스트에 묶어 확인한다.
    const ok = await app.botCheck.verify(botToken, { binding: key, hostname: new URL(origin!).hostname, source: meta.source });
    if (!ok) throw fail("BOT_CHECK_FAILED");
    const { allowed, retryAt } = await countHit(tx, app.env.AUTH_SECRET, "widget_project", String(widget.projectId), app.now());
    if (!allowed) throw fail("RATE_LIMITED", { retryAt });
    if (form.fixedType && fields.type !== form.fixedType) throw invalid("type", "NOT_ALLOWED");
    await applyRequestRules(tx, widget.organizationId, "public", fields);
    const checked = await checkTicketFields(tx, widget.organizationId, fields);
    const ticket = await insertTicket(tx, {
      ...checked,
      organizationId: widget.organizationId,
      customerId: widget.customerId,
      projectId: widget.projectId,
      channel: "widget",
      formId: form.id,
      requesterUserId: null,
      replyEmail: replyEmail ?? null,
    });
    await recordSubmission(tx, widget.organizationId, { widgetId: widget.id }, idempotencyKey, requestHash, ticket.id);
    await routeNewTicket(app, tx, ticket);
    await audit(
      tx,
      { system: true, organizationId: widget.organizationId, requestId: meta.requestId },
      { action: "ticket.created", targetType: "ticket", targetId: ticket.publicId, after: { channel: "widget", type: ticket.type } },
    );
    return { created: true, body: answer(ticket) };
  });
}

/** 위젯 응답의 CORS 머리글. 검증한 출처만 담고 자격 증명을 허용하지 않는다. */
export function widgetCors(origin: string) {
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  });
}
