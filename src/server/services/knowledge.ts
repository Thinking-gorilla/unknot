import { randomBytes } from "node:crypto";
import { and, count, desc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { knowledgeArticles, knowledgeLinks, tickets, users, type ArticleAudience, type ArticleStatus } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { findVisible } from "./tickets";

/** 지식 문서·FAQ(코드·상태 정의서 16.4, API 명세 20.4·20.5). */

const NO_ID = "00000000-0000-0000-0000-000000000000";
const AUDIENCES = ["public", "internal"] as const;
const STATUSES = ["draft", "in_review", "published"] as const;
const ACTIONS = ["submit", "return", "publish", "unpublish"] as const;
type Action = (typeof ACTIONS)[number];
type Article = typeof knowledgeArticles.$inferSelect;

const slug = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const articleInput = z.strictObject({ title: text(200), body: bodyText(50000), audience: z.enum(AUDIENCES), slug: slug.optional() });
export const articlePatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: text(200).optional(),
  body: bodyText(50000).optional(),
  audience: z.enum(AUDIENCES).optional(),
  slug: slug.optional(),
});
export const transitionInput = z.strictObject({ action: z.enum(ACTIONS), expectedVersion: z.number().int().min(1) });

const TRANSITIONS: Record<Action, { from: ArticleStatus; to: ArticleStatus; admin: boolean }> = {
  submit: { from: "draft", to: "in_review", admin: false },
  return: { from: "in_review", to: "draft", admin: true },
  publish: { from: "in_review", to: "published", admin: true },
  unpublish: { from: "published", to: "draft", admin: true },
};

/** 공개 FAQ에 고객별 내부 내용·직원 화면 링크가 섞이지 않게 한다(16.4). */
const INTERNAL_REFERENCE = /TKT-\d+|\/ops\/|\/admin\//i;

function assertStaff(actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
}

async function slugTaken(db: Db, organizationId: number, value: string, except = 0) {
  const [row] = await db.select({ id: knowledgeArticles.id }).from(knowledgeArticles).where(and(eq(knowledgeArticles.organizationId, organizationId), eq(knowledgeArticles.slug, value)));
  return !!row && row.id !== except;
}

async function findArticle(db: Db, actor: Actor, publicId: string, lock = false) {
  assertStaff(actor);
  const select = db
    .select()
    .from(knowledgeArticles)
    .where(and(eq(knowledgeArticles.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(knowledgeArticles.organizationId, actor.organizationId)));
  const [row] = lock ? await select.for("update") : await select;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

const nameOf = async (db: Db, id: number | null) => (id ? ((await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? "") : "");

function canOf(actor: Actor, article: Article) {
  const can = ["edit"];
  for (const action of ACTIONS) {
    const rule = TRANSITIONS[action];
    if (rule.from === article.status && (!rule.admin || actor.role === "admin")) can.push(action);
  }
  return can;
}

async function viewOf(db: Db, actor: Actor, article: Article, withBody = true) {
  const [links] = await db.select({ n: count() }).from(knowledgeLinks).where(eq(knowledgeLinks.articleId, article.id));
  return {
    id: article.publicId,
    slug: article.slug,
    title: article.title,
    ...(withBody ? { body: article.body } : {}),
    audience: article.audience,
    status: article.status,
    version: article.version,
    createdBy: { name: await nameOf(db, article.createdBy) },
    updatedBy: { name: await nameOf(db, article.updatedBy) },
    submittedAt: iso(article.submittedAt),
    published: article.publishedAt ? { by: { name: await nameOf(db, article.publishedBy) }, at: iso(article.publishedAt) } : null,
    ticketCount: links.n,
    can: canOf(actor, article),
    createdAt: iso(article.createdAt),
    updatedAt: iso(article.updatedAt),
  };
}

const like = (q: string) => `%${q.replace(/[%_\\]/g, "\\$&")}%`;

export async function listArticles(app: App, actor: Actor, query: { q: string | null; audience: string | null; status: string | null; limit: number; cursor: string | null }) {
  assertStaff(actor);
  if (query.audience && !(AUDIENCES as readonly string[]).includes(query.audience)) throw invalid("audience", "NOT_ALLOWED");
  if (query.status && !(STATUSES as readonly string[]).includes(query.status)) throw invalid("status", "NOT_ALLOWED");
  const q = query.q?.trim();
  const rows = await app.db
    .select({ row: knowledgeArticles, cursorTime: cursorTime(knowledgeArticles.updatedAt), cursorId: knowledgeArticles.id })
    .from(knowledgeArticles)
    .where(
      and(
        eq(knowledgeArticles.organizationId, actor.organizationId),
        query.audience ? eq(knowledgeArticles.audience, query.audience as ArticleAudience) : undefined,
        query.status ? eq(knowledgeArticles.status, query.status as ArticleStatus) : undefined,
        q ? or(ilike(knowledgeArticles.title, like(q)), ilike(knowledgeArticles.body, like(q))) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, knowledgeArticles.updatedAt, knowledgeArticles.id),
      ),
    )
    .orderBy(desc(knowledgeArticles.updatedAt), desc(knowledgeArticles.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: await Promise.all(page.items.map(({ row }) => viewOf(app.db, actor, row, false))), nextCursor: page.nextCursor };
}

export async function createArticle(app: App, actor: Actor, input: z.infer<typeof articleInput>, requestId: string) {
  assertStaff(actor);
  const row = await app.db.transaction(async (tx) => {
    const value = input.slug ?? `kb-${randomBytes(4).toString("hex")}`;
    if (await slugTaken(tx, actor.organizationId, value)) throw invalid("slug", "DUPLICATE");
    const [created] = await tx
      .insert(knowledgeArticles)
      .values({ organizationId: actor.organizationId, slug: value, title: input.title, body: input.body, audience: input.audience, createdBy: actor.userId, updatedBy: actor.userId })
      .returning();
    await audit(tx, { actor, requestId }, { action: "knowledge_article.created", targetType: "knowledge_article", targetId: created.publicId, after: { title: created.title, audience: created.audience } });
    return created;
  });
  return viewOf(app.db, actor, row);
}

export async function getArticle(app: App, actor: Actor, publicId: string) {
  return viewOf(app.db, actor, await findArticle(app.db, actor, publicId));
}

/** 내용을 고치면 상태는 초안이 된다. 게시된 문서도 다시 검토·게시하기 전까지 FAQ에서 빠진다. */
export async function updateArticle(app: App, actor: Actor, publicId: string, input: z.infer<typeof articlePatch>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const article = await findArticle(tx, actor, publicId, true);
    if (article.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (input.slug !== undefined && (await slugTaken(tx, actor.organizationId, input.slug, article.id))) throw invalid("slug", "DUPLICATE");
    const [updated] = await tx
      .update(knowledgeArticles)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.audience !== undefined ? { audience: input.audience } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        status: "draft",
        submittedAt: null,
        version: article.version + 1,
        updatedBy: actor.userId,
        updatedAt: app.now(),
      })
      .where(eq(knowledgeArticles.id, article.id))
      .returning();
    await audit(tx, { actor, requestId }, {
      action: "knowledge_article.updated",
      targetType: "knowledge_article",
      targetId: article.publicId,
      before: { title: article.title, audience: article.audience, status: article.status },
      after: { title: updated.title, audience: updated.audience, status: updated.status },
    });
    return updated;
  });
  return viewOf(app.db, actor, row);
}

export async function transitionArticle(app: App, actor: Actor, publicId: string, input: z.infer<typeof transitionInput>, requestId: string) {
  const row = await app.db.transaction(async (tx) => {
    const article = await findArticle(tx, actor, publicId, true);
    const rule = TRANSITIONS[input.action];
    if (rule.admin && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
    if (article.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (article.status !== rule.from) throw fail("INVALID_TRANSITION");
    if (input.action === "publish" && article.audience === "public" && INTERNAL_REFERENCE.test(article.body)) throw invalid("body", "NOT_ALLOWED");
    const now = app.now();
    const [updated] = await tx
      .update(knowledgeArticles)
      .set({
        status: rule.to,
        submittedAt: rule.to === "in_review" ? now : null,
        ...(input.action === "publish" ? { publishedBy: actor.userId, publishedAt: now } : {}),
        version: article.version + 1,
        updatedAt: now,
      })
      .where(eq(knowledgeArticles.id, article.id))
      .returning();
    await audit(tx, { actor, requestId }, {
      action: `knowledge_article.${input.action}`,
      targetType: "knowledge_article",
      targetId: article.publicId,
      before: { status: article.status },
      after: { status: updated.status },
    });
    return updated;
  });
  return viewOf(app.db, actor, row);
}

// ── FAQ(로그인한 모든 역할) ──────────────────────────────────────

const faqWhere = (organizationId: number) =>
  and(eq(knowledgeArticles.organizationId, organizationId), eq(knowledgeArticles.audience, "public"), eq(knowledgeArticles.status, "published"));

export async function listFaq(app: App, actor: Actor, q: string | null) {
  const term = q?.trim();
  const rows = await app.db
    .select()
    .from(knowledgeArticles)
    .where(and(faqWhere(actor.organizationId), term ? or(ilike(knowledgeArticles.title, like(term)), ilike(knowledgeArticles.body, like(term))) : undefined))
    .orderBy(desc(knowledgeArticles.publishedAt))
    .limit(200);
  return { items: rows.map((a) => ({ slug: a.slug, title: a.title, publishedAt: iso(a.publishedAt) })) };
}

export async function getFaq(app: App, actor: Actor, value: string) {
  const [row] = await app.db
    .select()
    .from(knowledgeArticles)
    .where(and(faqWhere(actor.organizationId), eq(knowledgeArticles.slug, value)));
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return { slug: row.slug, title: row.title, body: row.body, publishedAt: iso(row.publishedAt) };
}

// ── 티켓 연결 ───────────────────────────────────────────────────

async function linksOf(db: Db, ticketId: number) {
  return db
    .select({ article: knowledgeArticles, linkedAt: knowledgeLinks.linkedAt })
    .from(knowledgeLinks)
    .innerJoin(knowledgeArticles, eq(knowledgeArticles.id, knowledgeLinks.articleId))
    .where(eq(knowledgeLinks.ticketId, ticketId))
    .orderBy(knowledgeLinks.linkedAt);
}

const staffLinks = (rows: Awaited<ReturnType<typeof linksOf>>) =>
  rows.map(({ article, linkedAt }) => ({ id: article.publicId, slug: article.slug, title: article.title, audience: article.audience, status: article.status, linkedAt: iso(linkedAt) }));

/** 티켓의 지식 문서. 고객에게는 게시된 공개 FAQ만(16.4). 연결해도 열람 범위는 바뀌지 않는다. */
export async function ticketKnowledge(app: App, actor: Actor, ticketPublicId: string) {
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId));
  const rows = await linksOf(app.db, ticket.id);
  if (isStaff(actor.role)) return staffLinks(rows);
  return rows.filter(({ article }) => article.audience === "public" && article.status === "published").map(({ article }) => ({ slug: article.slug, title: article.title }));
}

export async function linkKnowledge(app: App, actor: Actor, ticketPublicId: string, articlePublicId: string, linked: boolean, requestId: string) {
  assertStaff(actor);
  if (!uuid.safeParse(ticketPublicId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, ticketPublicId));
  await app.db.transaction(async (tx) => {
    const article = await findArticle(tx, actor, articlePublicId);
    const where = and(eq(knowledgeLinks.ticketId, ticket.id), eq(knowledgeLinks.articleId, article.id));
    const [existing] = await tx.select().from(knowledgeLinks).where(where);
    if (linked && !existing) await tx.insert(knowledgeLinks).values({ ticketId: ticket.id, articleId: article.id, linkedBy: actor.userId });
    else if (!linked && existing) await tx.delete(knowledgeLinks).where(where);
    else return;
    await audit(tx, { actor, requestId }, {
      action: linked ? "knowledge_article.ticket_linked" : "knowledge_article.ticket_unlinked",
      targetType: "knowledge_article",
      targetId: article.publicId,
      after: { ticketId: ticket.publicId },
    });
  });
  return staffLinks(await linksOf(app.db, ticket.id));
}

