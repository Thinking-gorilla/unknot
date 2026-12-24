import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { checkPasswordPolicy } from "../auth/password";
import { agentCustomerAccess, apiTokens, customers, jiraAccounts, teamMembers, teams, userSessions, users, type Role, type TokenRevokeReason } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { createHumanUser, reserveHumanEmail, type Db } from "./accounts";
import { audit } from "./audit";
import { clearOwners } from "./project-repositories";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";

type UserRow = typeof users.$inferSelect;

/** 그 계정의 세션을 모두 끝내고 살아 있는 토큰을 폐기한다. 역할·소속·상태가 바뀔 때 같은 트랜잭션에서 부른다. */
export async function endAccess(tx: Db, app: App, user: UserRow, reason: TokenRevokeReason, by: Actor | null, requestId?: string) {
  await tx.delete(userSessions).where(eq(userSessions.userId, user.id));
  const revoked = await tx
    .update(apiTokens)
    .set({ revokedAt: app.now(), revokeReason: reason, revokedBy: by?.userId ?? null })
    .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
    .returning({ publicId: apiTokens.publicId });
  for (const token of revoked) {
    await audit(
      tx,
      by ? { actor: by, requestId } : { system: true, organizationId: user.organizationId, requestId },
      { action: "api_token.revoked", targetType: "api_token", targetId: token.publicId, after: { reason } },
    );
  }
}

async function views(app: App, rows: UserRow[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const customerIds = rows.map((row) => row.customerId).filter((v): v is number => v !== null);
  const ownCustomers = customerIds.length ? await app.db.select().from(customers).where(inArray(customers.id, customerIds)) : [];
  const access = await app.db
    .select({ userId: agentCustomerAccess.userId, id: customers.publicId, name: customers.name })
    .from(agentCustomerAccess)
    .innerJoin(customers, eq(customers.id, agentCustomerAccess.customerId))
    .where(inArray(agentCustomerAccess.userId, ids));
  const memberOf = await app.db
    .select({ userId: teamMembers.userId, id: teams.publicId, name: teams.name })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(inArray(teamMembers.userId, ids));
  return rows.map((row) => {
    const customer = ownCustomers.find((c) => c.id === row.customerId);
    return {
      id: row.publicId,
      email: row.isServiceAccount ? null : row.email,
      name: row.name,
      role: row.role,
      isServiceAccount: row.isServiceAccount,
      customer: customer ? { id: customer.publicId, name: customer.name } : null,
      allCustomers: row.allCustomers,
      customerAccess: access.filter((a) => a.userId === row.id).map(({ id, name }) => ({ id, name })),
      teams: memberOf.filter((m) => m.userId === row.id).map(({ id, name }) => ({ id, name })),
      status: row.status,
      lastLoginAt: iso(row.lastLoginAt),
      createdAt: iso(row.createdAt),
    };
  });
}

export const userView = async (app: App, row: UserRow) => (await views(app, [row]))[0];

export async function registerUser(
  app: App,
  actor: Actor,
  input: { email: string; name: string; password: string; role: Role; customerId?: string | null },
  requestId: string,
) {
  const customerRole = input.role === "customer" || input.role === "customer_admin";
  if (customerRole && !input.customerId) throw invalid("customerId", "REQUIRED");
  if (!customerRole && input.customerId) throw invalid("customerId", "NOT_ALLOWED");
  const passwordProblem = checkPasswordPolicy(input.password, [input.email, input.name]);
  if (passwordProblem) throw invalid("password", passwordProblem);

  const user = await app.db.transaction(async (tx) => {
    let customerId: number | null = null;
    if (input.customerId) {
      const [customer] = await tx.select().from(customers).where(and(
        eq(customers.publicId, input.customerId),
        eq(customers.organizationId, actor.organizationId),
      )).for("share");
      if (!customer) throw fail("RESOURCE_NOT_FOUND");
      if (!customer.isActive) throw invalid("customerId", "NOT_ALLOWED");
      customerId = customer.id;
    }
    await reserveHumanEmail(tx, input.email);
    const registered = await createHumanUser(tx, { ...input, customerId, organizationId: actor.organizationId });
    await audit(tx, { actor, requestId }, {
      action: "user.registered",
      targetType: "user",
      targetId: registered.publicId,
      after: { role: input.role, customerId: input.customerId ?? null },
    });
    return registered;
  });
  return userView(app, user);
}

export async function findUser(app: App, actor: Actor, publicId: string, db: Db = app.db) {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.publicId, publicId), eq(users.organizationId, actor.organizationId)));
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function listUsers(
  app: App,
  actor: Actor,
  query: { query: string | null; role: string | null; status: string | null; customerId: string | null; serviceOnly?: boolean; limit: number; cursor: string | null },
) {
  const conditions = [eq(users.organizationId, actor.organizationId)];
  if (query.query) conditions.push(or(ilike(users.name, `%${query.query}%`), ilike(users.email, `%${query.query}%`))!);
  if (query.role) conditions.push(eq(users.role, query.role as Role));
  if (query.status) conditions.push(eq(users.status, query.status as "active" | "inactive"));
  if (query.serviceOnly) conditions.push(eq(users.isServiceAccount, true));
  if (query.customerId) {
    conditions.push(sql`${users.customerId} = (select id from ${customers} where ${customers.publicId} = ${query.customerId})`);
  }
  const rows = await app.db
    .select({ row: users, cursorTime: cursorTime(users.createdAt), cursorId: users.id })
    .from(users)
    .where(and(...conditions, afterCursor(app.env.AUTH_SECRET, query.cursor, users.createdAt, users.id)))
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: await views(app, page.items.map((r) => r.row)), nextCursor: page.nextCursor };
}

async function assertNotLastAdmin(tx: Db, user: UserRow) {
  if (user.role !== "admin" || user.status !== "active") return;
  const others = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.organizationId, user.organizationId), eq(users.role, "admin"), eq(users.status, "active"), ne(users.id, user.id)))
    .for("update");
  if (others.length === 0) throw invalid("role", "NOT_ALLOWED");
}

export async function updateUser(
  app: App,
  actor: Actor,
  publicId: string,
  input: { role?: Role; customerId?: string | null; allCustomers?: boolean; status?: "active" | "inactive"; name?: string },
  requestId: string,
) {
  const id = await app.db.transaction(async (tx) => {
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.publicId, publicId), eq(users.organizationId, actor.organizationId)))
      .for("update");
    if (!user) throw fail("RESOURCE_NOT_FOUND");
    const touchesAccess = input.role !== undefined || input.customerId !== undefined || input.allCustomers !== undefined || input.status !== undefined;
    if (user.id === actor.userId && (input.role !== undefined || input.status !== undefined)) throw fail("ACTION_NOT_ALLOWED");

    const role = input.role ?? user.role;
    if (user.isServiceAccount && role === "admin") throw invalid("role", "NOT_ALLOWED");
    const customerRole = role === "customer" || role === "customer_admin";
    let customerId = user.customerId;
    if (customerRole) {
      if (input.customerId) {
        const [customer] = await tx
          .select()
          .from(customers)
          .where(and(eq(customers.publicId, input.customerId), eq(customers.organizationId, actor.organizationId)));
        if (!customer) throw fail("RESOURCE_NOT_FOUND");
        customerId = customer.id;
      }
      if (!customerId) throw invalid("customerId", "REQUIRED");
    } else {
      if (input.customerId) throw invalid("customerId", "NOT_ALLOWED");
      customerId = null;
    }
    const allCustomers = role === "agent" ? (input.allCustomers ?? user.allCustomers) : false;
    if (input.allCustomers && role !== "agent") throw invalid("allCustomers", "NOT_ALLOWED");
    const status = input.status ?? user.status;
    const roleChanged = role !== user.role || customerId !== user.customerId || allCustomers !== user.allCustomers;
    const statusChanged = status !== user.status;
    if ((role !== user.role || status === "inactive") && (roleChanged || statusChanged)) await assertNotLastAdmin(tx, user);

    await tx
      .update(users)
      .set({ role, customerId, allCustomers, status, name: input.name ?? user.name, updatedAt: app.now() })
      .where(eq(users.id, user.id));
    if (role !== user.role && (customerRole || role === "member")) {
      // 고객 역할과 직원 요청자는 팀과 고객사 범위를 갖지 않는다.
      await tx.delete(teamMembers).where(eq(teamMembers.userId, user.id));
      await tx.delete(agentCustomerAccess).where(eq(agentCustomerAccess.userId, user.id));
    }
    if (roleChanged) {
      await audit(tx, { actor, requestId }, {
        action: "user.role_changed",
        targetType: "user",
        targetId: user.publicId,
        before: { role: user.role, allCustomers: user.allCustomers, hasCustomer: user.customerId !== null },
        after: { role, allCustomers, customerId: input.customerId ?? null },
      });
    }
    if (statusChanged) {
      await audit(tx, { actor, requestId }, {
        action: "user.status_changed",
        targetType: "user",
        targetId: user.publicId,
        before: { status: user.status },
        after: { status },
      });
    }
    if (touchesAccess && (roleChanged || statusChanged)) {
      await endAccess(tx, app, user, statusChanged && status === "inactive" ? "deactivated" : "role_changed", actor, requestId);
    }
    // 비활성이 되거나 직원이 아니게 되면 저장소 담당을 지운다(코드·상태 정의서 19.2).
    if ((statusChanged && status === "inactive") || (roleChanged && role !== "admin" && role !== "agent")) {
      await clearOwners(tx, actor, requestId, [user.id]);
      await tx.delete(jiraAccounts).where(eq(jiraAccounts.userId, user.id));
    }
    return user.id;
  });
  const [row] = await app.db.select().from(users).where(eq(users.id, id));
  return userView(app, row);
}

export async function setCustomerAccess(
  app: App, actor: Actor, publicId: string, customerPublicIds: string[], requestId: string, allCustomers?: boolean,
) {
  const user = await app.db.transaction(async (tx) => {
    const [current] = await tx.select().from(users)
      .where(and(eq(users.publicId, publicId), eq(users.organizationId, actor.organizationId))).for("update");
    if (!current) throw fail("RESOURCE_NOT_FOUND");
    if (current.role !== "agent") throw invalid("customerIds", "NOT_ALLOWED");
    const unique = [...new Set(customerPublicIds)];
    if (allCustomers && unique.length) throw invalid("customerIds", "NOT_ALLOWED");
    const found = unique.length ? await tx.select({ id: customers.id }).from(customers)
      .where(and(inArray(customers.publicId, unique), eq(customers.organizationId, actor.organizationId))) : [];
    if (found.length !== unique.length) throw fail("RESOURCE_NOT_FOUND");
    // 전체 범위를 켜 둔 동안에는 지정 고객사 목록을 보존한다.
    if (!allCustomers) {
      await tx.delete(agentCustomerAccess).where(eq(agentCustomerAccess.userId, current.id));
      if (found.length) await tx.insert(agentCustomerAccess).values(
        found.map((customer) => ({ organizationId: current.organizationId, userId: current.id, customerId: customer.id, grantedBy: actor.userId })),
      );
    }
    const saved = allCustomers === undefined || allCustomers === current.allCustomers ? current
      : (await tx.update(users).set({ allCustomers, updatedAt: app.now() }).where(eq(users.id, current.id)).returning())[0];
    await audit(tx, { actor, requestId }, {
      action: "user.customer_access_changed", targetType: "user", targetId: current.publicId,
      before: { allCustomers: current.allCustomers },
      after: { allCustomers: saved.allCustomers, ...(allCustomers ? {} : { customerIds: unique }) },
    });
    await endAccess(tx, app, current, "role_changed", actor, requestId);
    return saved;
  });
  return userView(app, user);
}
