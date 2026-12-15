import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { customers, organizations, replyTemplates, tickets, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import { audit } from "./audit";
import type { Db } from "./accounts";
import { iso } from "./paging";
import { findVisible, ticketNumber } from "./tickets";

/** 답변 템플릿(F-28, API 명세 24.2, 코드·상태 정의서 20.2). */
export const TEMPLATE_LIMITS = { shared: 200, personal: 50, name: 80, body: 20_000 } as const;

export const templateInput = z.strictObject({ scope: z.enum(["shared", "personal"]), name: text(TEMPLATE_LIMITS.name), body: bodyText(TEMPLATE_LIMITS.body) });
export const templatePatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(TEMPLATE_LIMITS.name).optional(),
  body: bodyText(TEMPLATE_LIMITS.body).optional(),
});

type Template = typeof replyTemplates.$inferSelect;

/** 공용은 관리자, 개인은 주인만 바꾼다. */
const canEdit = (actor: Actor, row: Template) => (row.scope === "shared" ? actor.role === "admin" : row.ownerUserId === actor.userId);
/** 공용은 조직의 직원 모두, 개인은 주인만 본다. */
const visible = (actor: Actor) =>
  and(eq(replyTemplates.organizationId, actor.organizationId), or(eq(replyTemplates.scope, "shared"), eq(replyTemplates.ownerUserId, actor.userId)));

async function view(db: Db, actor: Actor, row: Template) {
  const [editor] = await db.select({ name: users.name }).from(users).where(eq(users.id, row.updatedBy));
  return {
    id: row.publicId,
    scope: row.scope,
    name: row.name,
    body: row.body,
    version: row.version,
    updatedBy: { name: editor?.name ?? "" },
    updatedAt: iso(row.updatedAt),
    archivedAt: row.archivedAt ? iso(row.archivedAt) : null,
    can: canEdit(actor, row) ? (row.archivedAt ? ["restore"] : ["edit", "archive"]) : [],
  };
}

function assertStaff(actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
}

async function load(db: Db, actor: Actor, publicId: string, lock = false) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  const query = db.select().from(replyTemplates).where(and(eq(replyTemplates.publicId, publicId), visible(actor)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function listTemplates(app: App, actor: Actor, options: { archived?: boolean } = {}) {
  assertStaff(actor);
  const rows = await app.db
    .select()
    .from(replyTemplates)
    .where(and(visible(actor), options.archived ? undefined : isNull(replyTemplates.archivedAt)))
    .orderBy(sql`${replyTemplates.scope} desc`, asc(sql`lower(${replyTemplates.name})`), asc(replyTemplates.id));
  return { items: await Promise.all(rows.map((row) => view(app.db, actor, row))), limits: TEMPLATE_LIMITS, variables: VARIABLES, canManageShared: actor.role === "admin" };
}

/** 보관하지 않은 같은 범위의 이름이 이미 있는지. 대소문자를 가리지 않는다. */
async function assertFree(db: Db, actor: Actor, scope: Template["scope"], name: string, exceptId?: number) {
  const [taken] = await db
    .select({ id: replyTemplates.id })
    .from(replyTemplates)
    .where(
      and(
        eq(replyTemplates.organizationId, actor.organizationId),
        eq(replyTemplates.scope, scope),
        scope === "personal" ? eq(replyTemplates.ownerUserId, actor.userId) : undefined,
        isNull(replyTemplates.archivedAt),
        sql`lower(${replyTemplates.name}) = lower(${name})`,
        exceptId ? sql`${replyTemplates.id} <> ${exceptId}` : undefined,
      ),
    );
  if (taken) throw invalid("name", "DUPLICATE");
}

async function assertRoom(db: Db, actor: Actor, scope: Template["scope"]) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(replyTemplates)
    .where(
      and(
        eq(replyTemplates.organizationId, actor.organizationId),
        eq(replyTemplates.scope, scope),
        scope === "personal" ? eq(replyTemplates.ownerUserId, actor.userId) : undefined,
        isNull(replyTemplates.archivedAt),
      ),
    );
  if (row.n >= TEMPLATE_LIMITS[scope]) throw invalid("name", "NOT_ALLOWED");
}

/** 공용 템플릿의 변경만 변경 이력에 남긴다. 개인 템플릿은 남기지 않는다. */
async function record(db: Db, actor: Actor, requestId: string, action: string, row: Template, before?: Template) {
  if (row.scope !== "shared") return;
  const shape = (t: Template) => ({ name: t.name, bodyLength: t.body.length, archived: !!t.archivedAt });
  await audit(db, { actor, requestId }, { action: `reply_template.${action}`, targetType: "reply_template", targetId: row.publicId, before: before ? shape(before) : null, after: shape(row) });
}

export async function createTemplate(app: App, actor: Actor, input: z.infer<typeof templateInput>, requestId: string) {
  assertStaff(actor);
  if (input.scope === "shared" && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  return app.db.transaction(async (tx) => {
    // 같은 범위의 만들기를 줄 세워 한도와 이름 중복을 정확히 본다.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`reply_template:${actor.organizationId}:${input.scope === "shared" ? "shared" : actor.userId}`}))`);
    await assertRoom(tx, actor, input.scope);
    await assertFree(tx, actor, input.scope, input.name);
    const [row] = await tx
      .insert(replyTemplates)
      .values({
        organizationId: actor.organizationId,
        scope: input.scope,
        ownerUserId: input.scope === "personal" ? actor.userId : null,
        name: input.name,
        body: input.body,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning();
    await record(tx, actor, requestId, "created", row);
    return view(tx, actor, row);
  });
}

export async function updateTemplate(app: App, actor: Actor, publicId: string, input: z.infer<typeof templatePatch>, requestId: string) {
  assertStaff(actor);
  return app.db.transaction(async (tx) => {
    const before = await load(tx, actor, publicId, true);
    if (!canEdit(actor, before)) throw fail("ACTION_NOT_ALLOWED");
    if (before.archivedAt) throw fail("INVALID_TRANSITION");
    if (before.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (input.name !== undefined && input.name.toLowerCase() !== before.name.toLowerCase()) await assertFree(tx, actor, before.scope, input.name, before.id);
    const [row] = await tx
      .update(replyTemplates)
      .set({ name: input.name ?? before.name, body: input.body ?? before.body, version: before.version + 1, updatedBy: actor.userId, updatedAt: app.now() })
      .where(eq(replyTemplates.id, before.id))
      .returning();
    await record(tx, actor, requestId, "updated", row, before);
    return view(tx, actor, row);
  });
}

export async function archiveTemplate(app: App, actor: Actor, publicId: string, archive: boolean, requestId: string) {
  assertStaff(actor);
  return app.db.transaction(async (tx) => {
    const before = await load(tx, actor, publicId, true);
    if (!canEdit(actor, before)) throw fail("ACTION_NOT_ALLOWED");
    if (!!before.archivedAt === archive) return view(tx, actor, before);
    if (!archive) {
      await assertRoom(tx, actor, before.scope);
      await assertFree(tx, actor, before.scope, before.name, before.id);
    }
    const [row] = await tx
      .update(replyTemplates)
      .set({ archivedAt: archive ? app.now() : null, archivedBy: archive ? actor.userId : null, version: before.version + 1, updatedAt: app.now() })
      .where(eq(replyTemplates.id, before.id))
      .returning();
    await record(tx, actor, requestId, archive ? "archived" : "restored", row, before);
    return view(tx, actor, row);
  });
}

/** 채움 항목(코드·상태 정의서 20.2). 이름은 화면에 보이는 한글 그대로다. */
export const VARIABLES = ["요청자", "티켓번호", "제목", "담당자", "고객사", "조직"] as const;
const PLACEHOLDER = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

/** 값이 없는 항목과 모르는 이름은 그대로 두고 unresolved 로 알린다. */
export function fillTemplate(body: string, values: Record<string, string | null | undefined>) {
  const unresolved: string[] = [];
  const filled = body.replace(PLACEHOLDER, (whole, raw: string) => {
    const name = raw.trim();
    const value = values[name];
    if (value) return value;
    if (!unresolved.includes(name)) unresolved.push(name);
    return whole;
  });
  return { body: filled, unresolved };
}

/** 그 티켓의 값으로 채운 본문을 돌려준다. 저장하지 않는다. 답변은 담당자가 확인하고 직접 보낸다. */
export async function renderTemplate(app: App, actor: Actor, ticketPublicId: string, templatePublicId: string) {
  assertStaff(actor);
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId));
  const template = await load(app.db, actor, templatePublicId);
  if (template.archivedAt) throw fail("RESOURCE_NOT_FOUND");
  const nameOf = async (id: number | null) => (id ? (await app.db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name : null);
  const [customer] = ticket.customerId ? await app.db.select({ name: customers.name }).from(customers).where(eq(customers.id, ticket.customerId)) : [];
  const [org] = await app.db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, actor.organizationId));
  return fillTemplate(template.body, {
    요청자: await nameOf(ticket.requesterUserId),
    티켓번호: ticketNumber(ticket.number),
    제목: ticket.title,
    담당자: await nameOf(actor.userId),
    고객사: customer?.name,
    조직: org?.name,
  });
}
