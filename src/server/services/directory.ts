import { and, asc, desc, eq, gte, ilike, lte, ne, sql } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { auditLogs, customers, mailDeliveries, organizations, projects, requestForms, users, widgets, type AuditTarget, type TicketType } from "../db/schema";
import { isUniqueViolation } from "./db-errors";
import { duplicateName, initProject } from "./projects";
import { organizationView } from "./teams";
import { fail, invalid } from "../http/errors";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";

const isUnique = (error: unknown) => isUniqueViolation(error);

/** 바뀐 항목만 before/after 로 뽑는다. */
function diff<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (after[key] !== undefined && after[key] !== before[key]) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: b, after: a, changed: Object.keys(a).length > 0 };
}

// ── 고객사 ──────────────────────────────────────────────────────

type Customer = typeof customers.$inferSelect;
const customerView = (row: Customer, userCount = 0) => ({
  id: row.publicId,
  name: row.name,
  isActive: row.isActive,
  aiTriageEnabled: row.aiTriageEnabled,
  waitingCloseDays: row.waitingCloseDays,
  userCount,
  createdAt: iso(row.createdAt),
});

export async function listCustomers(app: App, actor: Actor, query: { query: string | null; active: string | null; limit: number; cursor: string | null }) {
  const rows = await app.db
    .select({
      row: customers,
      userCount: sql<number>`(select count(*)::int from ${users} where ${users.customerId} = ${customers.id})`,
      cursorTime: cursorTime(customers.updatedAt),
      cursorId: customers.id,
    })
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, actor.organizationId),
        query.query ? ilike(customers.name, `%${query.query}%`) : undefined,
        query.active === null ? undefined : eq(customers.isActive, query.active === "true"),
        afterCursor(app.env.AUTH_SECRET, query.cursor, customers.updatedAt, customers.id),
      ),
    )
    .orderBy(desc(customers.updatedAt), desc(customers.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: page.items.map((r) => customerView(r.row, r.userCount)), nextCursor: page.nextCursor };
}

export async function createCustomer(app: App, actor: Actor, input: { name: string }, requestId: string) {
  try {
    return await app.db.transaction(async (tx) => {
      const [row] = await tx.insert(customers).values({ organizationId: actor.organizationId, name: input.name }).returning();
      await audit(tx, { actor, requestId }, { action: "customer.created", targetType: "customer", targetId: row.publicId, after: { name: row.name } });
      return customerView(row);
    });
  } catch (error) {
    if (isUnique(error)) throw invalid("name", "DUPLICATE");
    throw error;
  }
}

export async function updateCustomer(
  app: App,
  actor: Actor,
  publicId: string,
  input: { name?: string; isActive?: boolean; aiTriageEnabled?: boolean; waitingCloseDays?: number | null },
  requestId: string,
) {
  try {
    return await app.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.publicId, publicId), eq(customers.organizationId, actor.organizationId)))
        .for("update");
      if (!row) throw fail("RESOURCE_NOT_FOUND");
      const change = diff(row, input);
      if (!change.changed) return customerView(row);
      const [updated] = await tx.update(customers).set({ ...change.after, updatedAt: app.now() }).where(eq(customers.id, row.id)).returning();
      await audit(tx, { actor, requestId }, { action: "customer.updated", targetType: "customer", targetId: row.publicId, before: change.before, after: change.after });
      return customerView(updated);
    });
  } catch (error) {
    if (isUnique(error)) throw invalid("name", "DUPLICATE");
    throw error;
  }
}

// ── 공개 양식 ───────────────────────────────────────────────────

function selectForms(app: App) {
  return app.db
    .select({ row: requestForms, customer: { id: customers.publicId, name: customers.name } })
    .from(requestForms)
    .leftJoin(customers, eq(customers.id, requestForms.customerId));
}
type FormRow = Awaited<ReturnType<typeof selectForms>>[number];
const formView = (app: App, v: FormRow) => ({
  id: v.row.publicId,
  slug: v.row.slug,
  name: v.row.name,
  customer: v.customer?.id ? v.customer : null,
  fixedType: v.row.fixedType,
  isActive: v.row.isActive,
  version: v.row.version,
  url: `${app.env.APP_URL}/request/${v.row.slug}`,
  updatedAt: iso(v.row.updatedAt),
});

export async function listForms(app: App, actor: Actor, active: string | null) {
  const rows = await selectForms(app)
    .where(and(eq(requestForms.organizationId, actor.organizationId), active === null ? undefined : eq(requestForms.isActive, active === "true")))
    .orderBy(asc(requestForms.name), asc(requestForms.id));
  return { items: rows.map((row) => formView(app, row)) };
}

async function customerIdOf(app: App, actor: Actor, publicId: string | null | undefined) {
  if (!publicId) return null;
  const [customer] = await app.db
    .select()
    .from(customers)
    .where(and(eq(customers.publicId, publicId), eq(customers.organizationId, actor.organizationId)));
  if (!customer) throw fail("RESOURCE_NOT_FOUND");
  return customer.id;
}

export async function createForm(
  app: App,
  actor: Actor,
  input: { slug: string; name: string; customerId?: string | null; fixedType?: TicketType | null },
  requestId: string,
) {
  const customerId = await customerIdOf(app, actor, input.customerId);
  try {
    const id = await app.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(requestForms)
        .values({ organizationId: actor.organizationId, slug: input.slug, name: input.name, customerId, fixedType: input.fixedType ?? null, createdBy: actor.userId })
        .returning();
      await audit(tx, { actor, requestId }, {
        action: "request_form.created",
        targetType: "request_form",
        targetId: row.publicId,
        after: { slug: row.slug, name: row.name, customerId: input.customerId ?? null, fixedType: row.fixedType },
      });
      return row.id;
    });
    return formView(app, (await selectForms(app).where(eq(requestForms.id, id)))[0]);
  } catch (error) {
    if (isUnique(error)) throw invalid("slug", "DUPLICATE");
    throw error;
  }
}

export async function updateForm(
  app: App,
  actor: Actor,
  publicId: string,
  input: { expectedVersion: number; name?: string; customerId?: string | null; fixedType?: TicketType | null; isActive?: boolean },
  requestId: string,
) {
  const newCustomerId = input.customerId === undefined ? undefined : await customerIdOf(app, actor, input.customerId);
  const id = await app.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(requestForms)
      .where(and(eq(requestForms.publicId, publicId), eq(requestForms.organizationId, actor.organizationId)))
      .for("update");
    if (!row) throw fail("RESOURCE_NOT_FOUND");
    if (row.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (newCustomerId !== undefined && newCustomerId !== row.customerId) {
      const [used] = await tx.select({ id: widgets.id }).from(widgets).where(eq(widgets.formId, row.id));
      if (used) throw invalid("customerId", "IN_USE");
    }
    const change = diff(row, { name: input.name, customerId: newCustomerId, fixedType: input.fixedType, isActive: input.isActive });
    if (!change.changed) return row.id;
    await tx.update(requestForms).set({ ...change.after, version: row.version + 1, updatedAt: app.now() }).where(eq(requestForms.id, row.id));
    await audit(tx, { actor, requestId }, {
      action: "request_form.updated",
      targetType: "request_form",
      targetId: row.publicId,
      before: { ...change.before, customerId: undefined },
      after: { ...change.after, customerId: input.customerId },
    });
    return row.id;
  });
  return formView(app, (await selectForms(app).where(eq(requestForms.id, id)))[0]);
}

// ── 프로젝트와 위젯 ─────────────────────────────────────────────

type Project = typeof projects.$inferSelect;
const projectView = (row: Project, hasWidget: boolean) => ({ id: row.publicId, name: row.name, isActive: row.isActive, hasWidget });

export async function listProjects(app: App, actor: Actor, query: { query: string | null; isActive: string | null }) {
  // 관리 화면의 목록과 선택지가 함께 쓴다. 빠지는 프로젝트가 없게 모두 순번 내림차순으로 준다.
  const rows = await app.db
    .select({ row: projects, hasWidget: sql<boolean>`exists (select 1 from ${widgets} where ${widgets.projectId} = ${projects.id})` })
    .from(projects)
    .where(
      and(
        eq(projects.organizationId, actor.organizationId),
        query.query ? ilike(projects.name, `%${query.query}%`) : undefined,
        query.isActive === null ? undefined : eq(projects.isActive, query.isActive === "true"),
      ),
    )
    .orderBy(desc(projects.id));
  return { items: rows.map((r) => projectView(r.row, r.hasWidget)), nextCursor: null };
}

async function assertProjectNameFree(app: App, actor: Actor, name: string, exceptId?: number) {
  const [same] = await app.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.organizationId, actor.organizationId),
        eq(projects.name, name),
        eq(projects.isActive, true),
        exceptId ? ne(projects.id, exceptId) : undefined,
      ),
    );
  if (same) throw invalid("name", "DUPLICATE");
}

export async function createProject(app: App, actor: Actor, input: { name: string }, requestId: string) {
  await assertProjectNameFree(app, actor, input.name);
  return app.db
    .transaction(async (tx) => {
      const [row] = await tx.insert(projects).values({ organizationId: actor.organizationId, name: input.name }).returning();
      await initProject(tx, row, actor);
      await audit(tx, { actor, requestId }, { action: "project.created", targetType: "project", targetId: row.publicId, after: { name: row.name } });
      return projectView(row, false);
    })
    .catch(duplicateName);
}

async function findProject(app: App, actor: Actor, publicId: string) {
  const [row] = await app.db
    .select()
    .from(projects)
    .where(and(eq(projects.publicId, publicId), eq(projects.organizationId, actor.organizationId)));
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function updateProject(app: App, actor: Actor, publicId: string, input: { name?: string; isActive?: boolean }, requestId: string) {
  const row = await findProject(app, actor, publicId);
  const change = diff(row, input);
  const willBeActive = input.isActive ?? row.isActive;
  if (willBeActive && (input.name !== undefined || !row.isActive)) await assertProjectNameFree(app, actor, input.name ?? row.name, row.id);
  const [hasWidget] = await app.db.select({ id: widgets.id }).from(widgets).where(eq(widgets.projectId, row.id));
  if (!change.changed) return projectView(row, !!hasWidget);
  return app.db
    .transaction(async (tx) => {
      const [updated] = await tx.update(projects).set(change.after).where(eq(projects.id, row.id)).returning();
      await audit(tx, { actor, requestId }, { action: "project.updated", targetType: "project", targetId: row.publicId, before: change.before, after: change.after });
      return projectView(updated, !!hasWidget);
    })
    .catch(duplicateName);
}

/** HTTPS 출처만 받고 호스트·기본 포트를 정규화한 뒤 중복을 지운다. */
export function normalizeOrigins(values: string[]) {
  const out: string[] = [];
  for (const value of values) {
    let url: URL;
    try {
      url = new URL(value.trim());
    } catch {
      throw invalid("allowedOrigins", "INVALID_FORMAT");
    }
    // 경로·쿼리·사용자 정보·와일드카드를 거절한다. 끝의 "/" 하나는 받는다.
    const rest = value.trim().replace(/^https?:\/\/[^/?#]+/i, "");
    // 운영에서는 https 만 받는다. 개발에서는 이 PC 의 시험 사이트(http://localhost, http://127.0.0.1)도 받는다.
    const localTest = process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !localTest) || (rest !== "" && rest !== "/") || url.username || url.password || value.includes("*")) {
      throw invalid("allowedOrigins", "INVALID_FORMAT");
    }
    if (!out.includes(url.origin)) out.push(url.origin);
  }
  return out;
}

async function widgetView(app: App, project: Project) {
  const [row] = await app.db
    .select({ widget: widgets, customerId: customers.publicId, formId: requestForms.publicId })
    .from(widgets)
    .innerJoin(customers, eq(customers.id, widgets.customerId))
    .innerJoin(requestForms, eq(requestForms.id, widgets.formId))
    .where(eq(widgets.projectId, project.id));
  if (!row) {
    return { projectId: project.publicId, customerId: null, formId: null, publicKey: null, isActive: false, allowedOrigins: [], version: 0, installSnippet: null };
  }
  return {
    projectId: project.publicId,
    customerId: row.customerId,
    formId: row.formId,
    publicKey: row.widget.publicKey,
    isActive: row.widget.isActive,
    allowedOrigins: row.widget.allowedOrigins,
    version: row.widget.version,
    installSnippet: `<script src="${app.env.APP_URL}/widget.js" data-unknot-key="${row.widget.publicKey}" async></script>`,
  };
}

export async function getWidget(app: App, actor: Actor, projectPublicId: string) {
  return widgetView(app, await findProject(app, actor, projectPublicId));
}

export async function configureWidget(
  app: App,
  actor: Actor,
  projectPublicId: string,
  input: { expectedVersion: number; isActive: boolean; allowedOrigins: string[]; formId?: string | null },
  requestId: string,
) {
  const project = await findProject(app, actor, projectPublicId);
  const origins = normalizeOrigins(input.allowedOrigins);
  if (input.isActive && origins.length === 0) throw invalid("allowedOrigins", "REQUIRED");
  try {
    await app.db.transaction(async (tx) => {
      const [existing] = await tx.select().from(widgets).where(eq(widgets.projectId, project.id)).for("update");
      if ((existing?.version ?? 0) !== input.expectedVersion) throw fail("VERSION_CONFLICT");
      let formRow: typeof requestForms.$inferSelect | undefined;
      if (!existing) {
        if (!input.formId) throw invalid("formId", "REQUIRED");
        [formRow] = await tx
          .select()
          .from(requestForms)
          .where(and(eq(requestForms.publicId, input.formId), eq(requestForms.organizationId, actor.organizationId)));
        if (!formRow) throw fail("RESOURCE_NOT_FOUND");
        if (!formRow.customerId) throw invalid("formId", "NOT_ALLOWED");
      } else {
        [formRow] = await tx.select().from(requestForms).where(eq(requestForms.id, existing.formId));
        // 프로젝트·고객사·양식은 발급 뒤 고정한다.
        if (input.formId && input.formId !== formRow.publicId) throw invalid("formId", "NOT_ALLOWED");
      }
      if (input.isActive) {
        const [customer] = await tx.select().from(customers).where(eq(customers.id, formRow.customerId!));
        if (!project.isActive) throw invalid("isActive", "NOT_ALLOWED");
        if (!formRow.isActive) throw invalid("formId", "NOT_ALLOWED");
        if (!customer.isActive) throw invalid("isActive", "NOT_ALLOWED");
      }
      const version = (existing?.version ?? 0) + 1;
      if (existing) {
        await tx.update(widgets).set({ isActive: input.isActive, allowedOrigins: origins, version, updatedAt: app.now() }).where(eq(widgets.id, existing.id));
      } else {
        await tx.insert(widgets).values({
          organizationId: actor.organizationId,
          projectId: project.id,
          customerId: formRow.customerId!,
          formId: formRow.id,
          allowedOrigins: origins,
          isActive: input.isActive,
        });
      }
      await audit(tx, { actor, requestId }, {
        action: "widget.configured",
        targetType: "widget",
        targetId: project.publicId,
        before: existing ? { isActive: existing.isActive, allowedOrigins: existing.allowedOrigins } : null,
        after: { isActive: input.isActive, allowedOrigins: origins, version },
      });
    });
  } catch (error) {
    // 최초 설정이 동시에 들어온 경우
    if (isUnique(error)) throw fail("VERSION_CONFLICT");
    throw error;
  }
  return widgetView(app, project);
}

// ── 조직 설정·변경 이력·발송 기록 ───────────────────────────────

export async function getOrganization(app: App, actor: Actor) {
  const [row] = await app.db.select().from(organizations).where(eq(organizations.id, actor.organizationId));
  return organizationView(row);
}

export async function updateOrganization(app: App, actor: Actor, input: { name?: string }, requestId: string) {
  return app.db.transaction(async (tx) => {
    const [row] = await tx.select().from(organizations).where(eq(organizations.id, actor.organizationId)).for("update");
    const change = diff(row, input);
    if (change.changed) {
      await tx.update(organizations).set(change.after).where(eq(organizations.id, row.id));
      await audit(tx, { actor, requestId }, { action: "organization.updated", targetType: "organization", targetId: row.publicId, before: change.before, after: change.after });
    }
    return { name: input.name ?? row.name };
  });
}

export async function listAuditLogs(
  app: App,
  actor: Actor,
  query: { from: string | null; to: string | null; action: string | null; actorId: string | null; targetType: string | null; targetId: string | null; limit: number; cursor: string | null },
) {
  const date = (value: string | null, field: string) => {
    if (!value) return undefined;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw invalid(field, "INVALID_FORMAT");
    return parsed;
  };
  const from = date(query.from, "from");
  const to = date(query.to, "to");
  const rows = await app.db
    .select({
      row: auditLogs,
      actor: { id: users.publicId, name: users.name },
      cursorTime: cursorTime(auditLogs.occurredAt),
      cursorId: auditLogs.id,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(
      and(
        eq(auditLogs.organizationId, actor.organizationId),
        from ? gte(auditLogs.occurredAt, from) : undefined,
        to ? lte(auditLogs.occurredAt, to) : undefined,
        query.action ? eq(auditLogs.action, query.action) : undefined,
        query.targetType ? eq(auditLogs.targetType, query.targetType as AuditTarget) : undefined,
        query.targetId ? eq(auditLogs.targetId, query.targetId) : undefined,
        query.actorId ? eq(users.publicId, query.actorId) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, auditLogs.occurredAt, auditLogs.id),
      ),
    )
    .orderBy(desc(auditLogs.occurredAt), desc(auditLogs.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return {
    items: page.items.map((v) => ({
      id: v.row.publicId,
      occurredAt: iso(v.row.occurredAt),
      actor: v.actor?.id ? v.actor : null,
      via: v.row.via,
      action: v.row.action,
      targetType: v.row.targetType,
      targetId: v.row.targetId,
      before: v.row.before,
      after: v.row.after,
      reason: v.row.reason,
    })),
    nextCursor: page.nextCursor,
  };
}

export async function listMailDeliveries(app: App, actor: Actor, query: { status: string | null; kind: string | null; limit: number; cursor: string | null }) {
  const rows = await app.db
    .select({ row: mailDeliveries, cursorTime: cursorTime(mailDeliveries.createdAt), cursorId: mailDeliveries.id })
    .from(mailDeliveries)
    .where(
      and(
        eq(mailDeliveries.organizationId, actor.organizationId),
        query.status ? eq(mailDeliveries.status, query.status as "queued") : undefined,
        query.kind ? eq(mailDeliveries.kind, query.kind as "invitation") : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, mailDeliveries.createdAt, mailDeliveries.id),
      ),
    )
    .orderBy(desc(mailDeliveries.createdAt), desc(mailDeliveries.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return {
    items: page.items.map(({ row }) => ({
      id: row.publicId,
      kind: row.kind,
      toEmail: row.toEmail,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError,
      createdAt: iso(row.createdAt),
      sentAt: iso(row.sentAt),
    })),
    nextCursor: page.nextCursor,
  };
}
