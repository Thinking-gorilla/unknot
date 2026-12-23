import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { App } from "../app";
import { isStaff, TOKEN_PREFIX, type Actor } from "../auth/actor";
import { agentCustomerAccess, apiTokens, customers, users, type Role, type TokenScope } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { randomToken, sha256 } from "../security/keys";
import { createServiceUser } from "./accounts";
import { audit } from "./audit";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { findUser, listUsers, userView } from "./users";

export const ISSUABLE_SCOPES: TokenScope[] = ["tickets:read", "tickets:write", "projects:read", "projects:write"];
export const MAX_ACTIVE_TOKENS = 10;
const YEAR_MS = 366 * 24 * 3600_000;

type TokenRow = typeof apiTokens.$inferSelect;
type Owner = { publicId: string; name: string; isServiceAccount: boolean };

const stateOf = (row: TokenRow, now: Date) => (row.revokedAt ? "revoked" : row.expiresAt <= now ? "expired" : "active");
const tokenView = (row: TokenRow, owner: Owner, now: Date) => ({
  id: row.publicId,
  name: row.name,
  tokenPrefix: row.tokenPrefix,
  user: { id: owner.publicId, name: owner.name, isServiceAccount: owner.isServiceAccount },
  scopes: row.scopes,
  allowMcp: row.allowMcp,
  state: stateOf(row, now),
  expiresAt: iso(row.expiresAt),
  lastUsedAt: iso(row.lastUsedAt),
  lastUsedVia: row.lastUsedVia,
  createdAt: iso(row.createdAt),
});

export type NewToken = { name: string; scopes: TokenScope[]; expiresAt: string; allowMcp?: boolean };

async function issue(app: App, actor: Actor, owner: typeof users.$inferSelect, input: NewToken, requestId: string) {
  const now = app.now();
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0) throw invalid("scopes", "REQUIRED");
  if (scopes.some((scope) => !ISSUABLE_SCOPES.includes(scope) || (scope.startsWith("projects:") && !isStaff(owner.role)))) throw invalid("scopes", "NOT_ALLOWED");
  const expiresAt = new Date(input.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) throw invalid("expiresAt", "INVALID_FORMAT");
  if (expiresAt <= now || expiresAt.getTime() - now.getTime() > YEAR_MS) throw invalid("expiresAt", "NOT_ALLOWED");
  if (owner.status !== "active") throw invalid("userId", "NOT_ALLOWED");

  const token = TOKEN_PREFIX + randomToken(32);
  return app.db.transaction(async (tx) => {
    // 계정당 사용 중인 토큰 수를 세는 동안 같은 계정의 발급을 직렬화한다.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, owner.id)).for("update");
    const [{ active }] = await tx
      .select({ active: sql<number>`count(*)::int` })
      .from(apiTokens)
      .where(and(eq(apiTokens.userId, owner.id), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, now)));
    if (active >= MAX_ACTIVE_TOKENS) throw invalid("name", "NOT_ALLOWED");
    const [row] = await tx
      .insert(apiTokens)
      .values({
        organizationId: owner.organizationId,
        userId: owner.id,
        name: input.name,
        tokenPrefix: token.slice(0, 12),
        tokenHash: sha256(token),
        scopes,
        allowMcp: input.allowMcp ?? true,
        expiresAt,
        createdAt: now,
        createdBy: actor.userId,
      })
      .returning();
    await audit(tx, { actor, requestId }, {
      action: "api_token.created",
      targetType: "api_token",
      targetId: row.publicId,
      after: { name: row.name, userId: owner.publicId, scopes, expiresAt: iso(expiresAt) },
    });
    // 원문은 이 응답에서만 준다. DB에는 해시만 있다.
    return { ...tokenView(row, owner, now), token };
  });
}

/** 개인 토큰. 관리자와 담당자만 만든다. */
export async function createPersonalToken(app: App, actor: Actor, input: NewToken, requestId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const [owner] = await app.db.select().from(users).where(eq(users.id, actor.userId));
  return issue(app, actor, owner, input, requestId);
}

export async function createServiceToken(app: App, actor: Actor, userPublicId: string, input: NewToken, requestId: string) {
  const owner = await findUser(app, actor, userPublicId);
  if (!owner.isServiceAccount) throw fail("RESOURCE_NOT_FOUND");
  return issue(app, actor, owner, input, requestId);
}

export async function createServiceAccount(
  app: App,
  actor: Actor,
  input: { name: string; role: Exclude<Role, "admin">; customerId?: string | null; allCustomers?: boolean; customerIds?: string[] },
  requestId: string,
) {
  const customerRole = input.role === "customer" || input.role === "customer_admin";
  if (customerRole && !input.customerId) throw invalid("customerId", "REQUIRED");
  if (!customerRole && input.customerId) throw invalid("customerId", "NOT_ALLOWED");
  if (input.role !== "agent" && (input.allCustomers || input.customerIds?.length)) throw invalid("customerIds", "NOT_ALLOWED");
  const wanted = [...new Set([...(input.customerId ? [input.customerId] : []), ...(input.customerIds ?? [])])];
  const found = wanted.length
    ? await app.db
        .select()
        .from(customers)
        .where(and(inArray(customers.publicId, wanted), eq(customers.organizationId, actor.organizationId)))
    : [];
  if (found.length !== wanted.length) throw fail("RESOURCE_NOT_FOUND");
  const user = await app.db.transaction(async (tx) => {
    const created = await createServiceUser(tx, {
      organizationId: actor.organizationId,
      name: input.name,
      role: input.role,
      customerId: customerRole ? found[0].id : null,
      allCustomers: input.role === "agent" && !!input.allCustomers,
    });
    if (input.role === "agent" && found.length) {
      await tx.insert(agentCustomerAccess).values(
        found.map((customer) => ({ organizationId: actor.organizationId, userId: created.id, customerId: customer.id, grantedBy: actor.userId })),
      );
    }
    await audit(tx, { actor, requestId }, {
      action: "service_account.created",
      targetType: "user",
      targetId: created.publicId,
      after: { name: created.name, role: created.role, customerId: input.customerId ?? null },
    });
    return created;
  });
  return userView(app, user);
}

export const listServiceAccounts = (app: App, actor: Actor, query: { customerId: string | null; status: string | null }) =>
  listUsers(app, actor, { query: null, role: null, status: query.status, customerId: query.customerId, serviceOnly: true, limit: 100, cursor: null });

function selectTokens(app: App) {
  return app.db
    .select({
      row: apiTokens,
      owner: { publicId: users.publicId, name: users.name, isServiceAccount: users.isServiceAccount },
      cursorTime: cursorTime(apiTokens.createdAt),
      cursorId: apiTokens.id,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId));
}

export async function listMyTokens(app: App, actor: Actor) {
  const now = app.now();
  const rows = await selectTokens(app).where(eq(apiTokens.userId, actor.userId)).orderBy(desc(apiTokens.createdAt), desc(apiTokens.id)).limit(100);
  return { items: rows.map((v) => tokenView(v.row, v.owner, now)) };
}

export async function listAllTokens(app: App, actor: Actor, query: { userId: string | null; state: string | null; limit: number; cursor: string | null }) {
  const now = app.now();
  const state =
    query.state === "revoked"
      ? isNotNull(apiTokens.revokedAt)
      : query.state === "expired"
        ? and(isNull(apiTokens.revokedAt), lte(apiTokens.expiresAt, now))
        : query.state === "active"
          ? and(isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, now))
          : undefined;
  if (query.state && !state) throw invalid("state", "NOT_ALLOWED");
  const rows = await selectTokens(app)
    .where(
      and(
        eq(apiTokens.organizationId, actor.organizationId),
        query.userId ? eq(users.publicId, query.userId) : undefined,
        state,
        afterCursor(app.env.AUTH_SECRET, query.cursor, apiTokens.createdAt, apiTokens.id),
      ),
    )
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: page.items.map((v) => tokenView(v.row, v.owner, now)), nextCursor: page.nextCursor };
}

/** mine 이면 내 토큰만, 아니면 조직의 모든 토큰(관리자). 이미 폐기된 토큰도 성공으로 본다. */
export async function revokeToken(app: App, actor: Actor, publicId: string, mine: boolean, requestId: string) {
  const [row] = await app.db
    .select()
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.publicId, publicId),
        eq(apiTokens.organizationId, actor.organizationId),
        mine ? eq(apiTokens.userId, actor.userId) : undefined,
      ),
    );
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  if (row.revokedAt) return;
  await app.db.transaction(async (tx) => {
    await tx.update(apiTokens).set({ revokedAt: app.now(), revokedBy: actor.userId, revokeReason: "manual" }).where(eq(apiTokens.id, row.id));
    await audit(tx, { actor, requestId }, { action: "api_token.revoked", targetType: "api_token", targetId: row.publicId, after: { reason: "manual" } });
  });
}
