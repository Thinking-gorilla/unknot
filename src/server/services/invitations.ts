import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { App } from "../app";
import { assertRecentReauth, type Actor } from "../auth/actor";
import { checkPasswordPolicy } from "../auth/password";
import { customers, invitations, mailDeliveries, organizations, teamMembers, teams, users, type Role } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { derivedToken, randomToken, sha256 } from "../security/keys";
import { createHumanUser, reserveHumanEmail, type Db } from "./accounts";
import { audit } from "./audit";
import { login } from "./auth";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { customerInScope, staffCustomerScope } from "./scope";

export const INVITE_TTL_MS = 72 * 60 * 60_000;
type Row = typeof invitations.$inferSelect;
type Meta = { headers: Headers; source: string; requestId: string };

export function invitationState(row: Pick<Row, "acceptedAt" | "revokedAt" | "expiresAt">, now: Date) {
  if (row.acceptedAt) return "accepted" as const;
  if (row.revokedAt) return "revoked" as const;
  return row.expiresAt <= now ? ("expired" as const) : ("pending" as const);
}

const inviter = alias(users, "inviter");
function selectViews(db: Db) {
  return db
    .select({
      row: invitations,
      customer: { id: customers.publicId, name: customers.name },
      team: { id: teams.publicId, name: teams.name },
      invitedBy: inviter.name,
      mailStatus: sql<string | null>`(select m.status from ${mailDeliveries} m where m.invitation_id = ${invitations.id} order by m.id desc limit 1)`,
      mailAttempts: sql<number | null>`(select m.attempts from ${mailDeliveries} m where m.invitation_id = ${invitations.id} order by m.id desc limit 1)`,
      cursorTime: cursorTime(invitations.createdAt),
      cursorId: invitations.id,
    })
    .from(invitations)
    .innerJoin(inviter, eq(inviter.id, invitations.invitedBy))
    .leftJoin(customers, eq(customers.id, invitations.customerId))
    .leftJoin(teams, eq(teams.id, invitations.teamId));
}
type ViewRow = Awaited<ReturnType<typeof selectViews>>[number];

const toView = (v: ViewRow, now: Date) => ({
  id: v.row.publicId,
  email: v.row.email,
  role: v.row.role,
  customer: v.customer?.id ? v.customer : null,
  team: v.team?.id ? v.team : null,
  state: invitationState(v.row, now),
  expiresAt: iso(v.row.expiresAt),
  invitedBy: { name: v.invitedBy },
  createdAt: iso(v.row.createdAt),
  mail: v.mailStatus ? { status: v.mailStatus, attempts: v.mailAttempts ?? 0 } : null,
});

async function viewOf(app: App, id: number, db: Db = app.db) {
  const [row] = await selectViews(db).where(eq(invitations.id, id));
  return toView(row, app.now());
}

/** 초대 행과 메일 작업을 만든다. */
async function insertInvitation(
  app: App,
  tx: Db,
  actor: Actor,
  input: { email: string; role: Role; customerId: number | null; teamId: number | null },
) {
  const nonce = randomToken(16);
  const [row] = await tx
    .insert(invitations)
    .values({
      organizationId: actor.organizationId,
      email: input.email,
      role: input.role,
      customerId: input.customerId,
      teamId: input.teamId,
      tokenNonce: nonce,
      tokenHash: sha256(derivedToken(app.env.AUTH_SECRET, "invitation", nonce)),
      expiresAt: new Date(app.now().getTime() + INVITE_TTL_MS),
      invitedBy: actor.userId,
    })
    .returning();
  const [delivery] = await tx
    .insert(mailDeliveries)
    .values({ organizationId: actor.organizationId, kind: "invitation", toEmail: input.email, invitationId: row.id })
    .returning();
  await app.queue.sendMail(tx, delivery.publicId);
  return row;
}

/** agent 는 customer 역할만, 자기 범위의 고객사로만 초대한다. */
function assertMayInvite(actor: Actor, role: Role) {
  if (actor.role === "admin") return;
  if (actor.role !== "agent" || role !== "customer") throw fail("ACTION_NOT_ALLOWED");
}

/**
 * 초대 링크를 새로 내보내는 동작(만들기·다시 보내기)의 검사. customer 가 아닌 역할(admin·agent·member·customer_admin)의
 * 초대는 권한을 넓히는 동작이라 최근에 다시 인증한 세션만 한다(API 명세 2.9).
 * 훔친 세션만으로 새 관리자 계정을 만들지 못하게 한다. 취소는 권한을 줄이는 동작이라 묻지 않는다.
 */
function assertMayIssue(app: App, actor: Actor, role: Role) {
  assertMayInvite(actor, role);
  if (role !== "customer") assertRecentReauth(app, actor);
}

export async function createInvitation(
  app: App,
  actor: Actor,
  input: { email: string; role: Role; customerId?: string | null; teamId?: string | null },
  requestId: string,
) {
  assertMayIssue(app, actor, input.role);
  const customerRole = input.role === "customer" || input.role === "customer_admin";
  if (customerRole && !input.customerId) throw invalid("customerId", "REQUIRED");
  if (!customerRole && input.customerId) throw invalid("customerId", "NOT_ALLOWED");
  if (input.teamId && input.role !== "admin" && input.role !== "agent") throw invalid("teamId", "NOT_ALLOWED");

  let customerId: number | null = null;
  if (input.customerId) {
    const customer = await customerInScope(app, actor, input.customerId);
    if (!customer) throw fail("RESOURCE_NOT_FOUND");
    if (!customer.isActive) throw invalid("customerId", "NOT_ALLOWED");
    customerId = customer.id;
  }
  let teamId: number | null = null;
  if (input.teamId) {
    const [team] = await app.db
      .select()
      .from(teams)
      .where(and(eq(teams.publicId, input.teamId), eq(teams.organizationId, actor.organizationId)));
    if (!team) throw fail("RESOURCE_NOT_FOUND");
    if (!team.isActive) throw invalid("teamId", "NOT_ALLOWED");
    teamId = team.id;
  }
  const id = await app.db.transaction(async (tx) => {
    await reserveHumanEmail(tx, input.email);
    const row = await insertInvitation(app, tx, actor, { email: input.email, role: input.role, customerId, teamId });
    await audit(tx, { actor, requestId }, {
      action: "invitation.created",
      targetType: "invitation",
      targetId: row.publicId,
      after: { email: row.email, role: row.role, customerId: input.customerId ?? null, teamId: input.teamId ?? null },
    });
    return row.id;
  });
  return viewOf(app, id);
}

async function scopeCondition(app: App, actor: Actor) {
  const base = eq(invitations.organizationId, actor.organizationId);
  if (actor.role === "admin") return base;
  const scope = await staffCustomerScope(app.db, actor);
  if (scope === "all") return and(base, eq(invitations.role, "customer"));
  if (scope.length === 0) return sql`false`;
  return and(base, eq(invitations.role, "customer"), sql`${invitations.customerId} in ${scope}`);
}

export async function listInvitations(app: App, actor: Actor, query: { state: string | null; limit: number; cursor: string | null }) {
  const now = app.now();
  const state =
    query.state === "accepted"
      ? sql`${invitations.acceptedAt} is not null`
      : query.state === "revoked"
        ? sql`${invitations.revokedAt} is not null`
        : query.state === "expired"
          ? sql`${invitations.acceptedAt} is null and ${invitations.revokedAt} is null and ${invitations.expiresAt} <= ${now}`
          : query.state === "pending"
            ? sql`${invitations.acceptedAt} is null and ${invitations.revokedAt} is null and ${invitations.expiresAt} > ${now}`
            : undefined;
  if (query.state && !state) throw invalid("state", "NOT_ALLOWED");
  const rows = await selectViews(app.db)
    .where(and(await scopeCondition(app, actor), state, afterCursor(app.env.AUTH_SECRET, query.cursor, invitations.createdAt, invitations.id)))
    .orderBy(desc(invitations.createdAt), desc(invitations.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  return { items: page.items.map((row) => toView(row, now)), nextCursor: page.nextCursor };
}

async function findInScope(app: App, actor: Actor, publicId: string) {
  const [row] = await app.db
    .select()
    .from(invitations)
    .where(and(eq(invitations.publicId, publicId), await scopeCondition(app, actor)));
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

/** 새 초대를 만들고 이전 링크를 못 쓰게 한다. */
export async function resendInvitation(app: App, actor: Actor, publicId: string, requestId: string) {
  const old = await findInScope(app, actor, publicId);
  assertMayIssue(app, actor, old.role);
  const state = invitationState(old, app.now());
  if (state === "accepted" || state === "revoked") throw invalid("state", "NOT_ALLOWED");
  const id = await app.db.transaction(async (tx) => {
    const [revoked] = await tx.update(invitations).set({ revokedAt: app.now() })
      .where(and(eq(invitations.id, old.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning({ id: invitations.id });
    if (!revoked) throw invalid("state", "NOT_ALLOWED");
    const row = await insertInvitation(app, tx, actor, { email: old.email, role: old.role, customerId: old.customerId, teamId: old.teamId });
    await audit(tx, { actor, requestId }, {
      action: "invitation.resent",
      targetType: "invitation",
      targetId: row.publicId,
      before: { invitationId: old.publicId },
    });
    return row.id;
  });
  return viewOf(app, id);
}

export async function revokeInvitation(app: App, actor: Actor, publicId: string, requestId: string) {
  const row = await findInScope(app, actor, publicId);
  assertMayInvite(actor, row.role);
  const state = invitationState(row, app.now());
  if (state === "accepted" || state === "revoked") throw invalid("state", "NOT_ALLOWED");
  await app.db.transaction(async (tx) => {
    await tx.update(invitations).set({ revokedAt: app.now() }).where(eq(invitations.id, row.id));
    await audit(tx, { actor, requestId }, { action: "invitation.revoked", targetType: "invitation", targetId: row.publicId });
  });
}

async function findByToken(app: App, token: string) {
  const [row] = await app.db.select().from(invitations).where(eq(invitations.tokenHash, sha256(token)));
  if (!row || invitationState(row, app.now()) !== "pending") throw fail("TOKEN_INVALID");
  return row;
}

export async function lookupInvitation(app: App, token: string) {
  const row = await findByToken(app, token);
  const [org] = await app.db.select().from(organizations).where(eq(organizations.id, row.organizationId));
  const [customer] = row.customerId ? await app.db.select().from(customers).where(eq(customers.id, row.customerId)) : [];
  return {
    email: row.email,
    role: row.role,
    organizationName: org.name,
    customerName: customer?.name ?? null,
    expiresAt: iso(row.expiresAt),
  };
}

/** 계정을 만들고 바로 로그인시킨다. 초대받은 이메일은 바꿀 수 없다. */
export async function acceptInvitation(app: App, input: { token: string; name: string; password: string }, meta: Meta) {
  const row = await findByToken(app, input.token);
  const problem = checkPasswordPolicy(input.password, [row.email, input.name]);
  if (problem) throw invalid("password", problem);
  await app.db.transaction(async (tx) => {
    // 같은 링크의 동시 수락을 직렬화한다.
    const [locked] = await tx.select().from(invitations).where(eq(invitations.id, row.id)).for("update");
    if (!locked || invitationState(locked, app.now()) !== "pending") throw fail("TOKEN_INVALID");
    const user = await createHumanUser(tx, {
      organizationId: row.organizationId,
      email: row.email,
      name: input.name,
      password: input.password,
      role: row.role,
      customerId: row.customerId,
    });
    await tx.update(invitations).set({ acceptedAt: app.now(), acceptedUserId: user.id }).where(eq(invitations.id, row.id));
    if (row.teamId) {
      await tx.insert(teamMembers).values({ organizationId: row.organizationId, teamId: row.teamId, userId: user.id, addedBy: row.invitedBy });
    }
    await audit(
      tx,
      { system: true, organizationId: row.organizationId, actorUserId: user.id, requestId: meta.requestId },
      { action: "invitation.accepted", targetType: "invitation", targetId: row.publicId, after: { userId: user.publicId } },
    );
  });
  return login(app, { email: row.email, password: input.password }, meta);
}
