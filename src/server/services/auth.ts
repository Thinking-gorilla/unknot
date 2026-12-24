import { isIP } from "node:net";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { App } from "../app";
import { isStaff, librarySession, type Actor } from "../auth/actor";
import { burnPasswordCheck, checkPasswordPolicy, verifyPassword } from "../auth/password";
import { assertLoginAllowed, clearLoginFailures, recordLoginFailure, throttleKeys, type ThrottleKeys } from "../auth/throttle";
import {
  agentCustomerAccess,
  apiTokens,
  customers,
  mailDeliveries,
  passwordResets,
  teamMembers,
  teams,
  userAccounts,
  userSessions,
  users,
} from "../db/schema";
import { fail, invalid } from "../http/errors";
import { derivedToken, keyedHash, randomToken, sha256 } from "../security/keys";
import { setPassword, type Db } from "./accounts";
import { audit, securityEvent } from "./audit";
import { countHit } from "./rate-limit";

export const RESET_TTL_MS = 60 * 60_000;

type Meta = { headers: Headers; source: string; requestId: string };
type UserRow = typeof users.$inferSelect;

/**
 * 인증 라이브러리에 넘길 머리글. 쿠키와 발신 정보만 옮긴다.
 * 라이브러리가 세션 행에 적는 발신지는 호출자가 보낸 X-Forwarded-For 가 아니라 우리가 판정한 발신지(sourceOf)다.
 */
function libraryHeaders(app: App, { headers, source }: Pick<Meta, "headers" | "source">, withCookie = true) {
  const out = new Headers({ "content-type": "application/json", origin: new URL(app.env.APP_URL).origin });
  const agent = headers.get("user-agent");
  if (agent) out.set("user-agent", agent);
  const address = source.replace(/\/64$/, "");
  if (isIP(address)) out.set("x-forwarded-for", address);
  const cookie = headers.get("cookie");
  if (withCookie && cookie) out.set("cookie", cookie);
  return out;
}

const cookiesOf = (response: Response) => {
  const headers = new Headers();
  for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return headers;
};

export const homeOf = (role: UserRow["role"]) => (isStaff(role) ? "/ops/tickets" : "/portal/tickets");

async function signedIn(app: App, user: UserRow) {
  const customer = user.customerId
    ? (await app.db.select().from(customers).where(eq(customers.id, user.customerId)))[0]
    : null;
  return {
    status: "signed_in" as const,
    user: {
      id: user.publicId,
      email: user.email,
      name: user.name,
      role: user.role,
      customer: customer ? { id: customer.publicId, name: customer.name } : null,
    },
    home: homeOf(user.role),
  };
}

async function failLogin(app: App, keys: ThrottleKeys, user: UserRow | undefined, meta: Meta) {
  const locked = await recordLoginFailure(app.db, keys, app.now());
  await securityEvent(app.db, {
    kind: "login_failed",
    organizationId: user?.organizationId ?? null,
    userId: user?.id ?? null,
    accountKeyHash: keys.account,
    sourceKeyHash: keys.source,
  });
  if (locked) {
    await audit(
      app.db,
      { system: true, organizationId: user?.organizationId ?? null, requestId: meta.requestId },
      { action: "auth.login_locked", targetType: "user", targetId: user?.publicId ?? null },
    );
  }
  return fail("INVALID_CREDENTIALS");
}

/** 세션을 발급한 뒤의 공통 처리: 실패 집계 지우기, 마지막 로그인, 다시 인증 시각, 변경 이력. */
async function afterSessionIssued(app: App, user: UserRow, keys: ThrottleKeys, sessionToken: string | undefined, meta: Meta) {
  const now = app.now();
  await clearLoginFailures(app.db, keys);
  await app.db.update(users).set({ lastLoginAt: now }).where(eq(users.id, user.id));
  if (sessionToken) await app.db.update(userSessions).set({ reauthAt: now, lastSeenAt: now }).where(eq(userSessions.token, sessionToken));
  await audit(
    app.db,
    { system: true, organizationId: user.organizationId, actorUserId: user.id, requestId: meta.requestId },
    { action: "auth.login_succeeded", targetType: "user", targetId: user.publicId },
  );
}

export async function login(app: App, input: { email: string; password: string }, meta: Meta) {
  const keys = throttleKeys(app.env.AUTH_SECRET, input.email, meta.source);
  await assertLoginAllowed(app.db, keys, app.now());
  const [user] = await app.db.select().from(users).where(eq(sql`lower(${users.email})`, input.email));
  // 계정이 없거나 비활성이어도 같은 응답, 비슷한 시간.
  if (!user || user.status !== "active" || user.isServiceAccount) {
    await burnPasswordCheck(input.password);
    throw await failLogin(app, keys, user, meta);
  }
  const response = await app.auth.api.signInEmail({
    body: { email: user.email, password: input.password },
    headers: libraryHeaders(app, meta, false),
    asResponse: true,
  });
  if (!response.ok) throw await failLogin(app, keys, user, meta);
  const result = (await response.json()) as { token?: string };
  await afterSessionIssued(app, user, keys, result.token, meta);
  return { body: await signedIn(app, user), headers: cookiesOf(response) };
}

export async function sessionInfo(app: App, actor: Actor) {
  const [customer] = actor.customerId ? await app.db.select().from(customers).where(eq(customers.id, actor.customerId)) : [];
  const access =
    actor.role === "agent"
      ? await app.db
          .select({ id: customers.publicId })
          .from(agentCustomerAccess)
          .innerJoin(customers, eq(customers.id, agentCustomerAccess.customerId))
          .where(eq(agentCustomerAccess.userId, actor.userId))
      : [];
  const memberOf = await app.db
    .select({ id: teams.publicId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(eq(teamMembers.userId, actor.userId));
  return {
    user: {
      id: actor.userPublicId,
      email: actor.email,
      name: actor.name,
      role: actor.role,
      customer: customer ? { id: customer.publicId, name: customer.name } : null,
    },
    scope: {
      allCustomers: actor.role === "admin" || actor.allCustomers,
      customerIds: access.map((row) => row.id),
      teamIds: memberOf.map((row) => row.id),
    },
    home: homeOf(actor.role),
    expiresAt: actor.session?.expiresAt.toISOString() ?? null,
    idleExpiresAt: actor.session?.idleExpiresAt.toISOString() ?? null,
  };
}

/**
 * 비밀번호를 바꾸면 라이브러리가 세션을 새로 발급한다. 방금 본인 확인을 마친 것이므로
 * 새 세션(다시 인증 시각이 비어 있는 세션)에 다시 인증 시각과 마지막 사용 시각을 찍는다.
 */
async function stampReissuedSessions(app: App, userId: number) {
  const now = app.now();
  await app.db.update(userSessions).set({ reauthAt: now, lastSeenAt: now }).where(and(eq(userSessions.userId, userId), isNull(userSessions.reauthAt)));
}

/** 세션이 없어도 성공으로 본다. */
export async function logout(app: App, meta: Meta) {
  const found = await librarySession(app, libraryHeaders(app, meta));
  const response = await app.auth.api.signOut({ headers: libraryHeaders(app, meta), asResponse: true });
  if (found) {
    const [user] = await app.db.select().from(users).where(eq(users.id, Number(found.session.userId)));
    if (user) {
      await audit(
        app.db,
        { system: true, organizationId: user.organizationId, actorUserId: user.id, requestId: meta.requestId },
        { action: "auth.logout", targetType: "session", targetId: null },
      );
    }
  }
  return cookiesOf(response);
}

function assertPasswordPolicy(password: string, related: string[], field = "newPassword") {
  const problem = checkPasswordPolicy(password, related);
  if (problem) throw invalid(field, problem);
}

/**
 * 비밀번호가 바뀌면 그 계정의 살아 있는 개인 토큰을 폐기한다. 비밀번호를 알던 사람이 만들어 둔 토큰이
 * 비밀번호를 바꾼 뒤에도 남지 않게 한다. 폐기 사유 코드에 맞는 값이 없어 manual 로 적고, 까닭은 변경 이력에 남긴다.
 */
async function revokeTokensOnPasswordChange(
  tx: Db,
  app: App,
  userId: number,
  by: Parameters<typeof audit>[1],
  why: "password_changed" | "password_reset",
) {
  const revoked = await tx
    .update(apiTokens)
    .set({ revokedAt: app.now(), revokeReason: "manual", revokedBy: userId })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ publicId: apiTokens.publicId });
  for (const token of revoked) {
    await audit(tx, by, { action: "api_token.revoked", targetType: "api_token", targetId: token.publicId, after: { reason: why } });
  }
}

/** 본인 비밀번호 변경. 지금 세션을 뺀 나머지 세션을 끝내고 개인 토큰을 폐기한다. */
export async function changePassword(app: App, actor: Actor, input: { currentPassword: string; newPassword: string }, meta: Meta) {
  assertPasswordPolicy(input.newPassword, [actor.email, actor.name]);
  // 현재 비밀번호 확인은 로그인과 같은 실패 집계·차단을 지난다. 세션만 훔친 사람이 여기서 비밀번호를 무제한 대입하지 못한다.
  await verifyIdentity(app, actor, input, meta);
  const response = await app.auth.api.changePassword({
    body: { currentPassword: input.currentPassword, newPassword: input.newPassword, revokeOtherSessions: true },
    headers: libraryHeaders(app, meta),
    asResponse: true,
  });
  if (!response.ok) {
    await securityEvent(app.db, { kind: "reauth_failed", organizationId: actor.organizationId, userId: actor.userId });
    throw fail("INVALID_CREDENTIALS");
  }
  await app.db.transaction(async (tx) => {
    await tx.update(users).set({ passwordChangedAt: app.now() }).where(eq(users.id, actor.userId));
    await revokeTokensOnPasswordChange(tx, app, actor.userId, { actor, requestId: meta.requestId }, "password_changed");
  });
  await stampReissuedSessions(app, actor.userId);
  await audit(app.db, { actor, requestId: meta.requestId }, { action: "auth.password_changed", targetType: "user", targetId: actor.userPublicId });
  return cookiesOf(response);
}

/** 재설정 링크를 등록하고 메일 작업을 넣는다. */
export async function issuePasswordReset(app: App, tx: Parameters<typeof setPassword>[0], user: UserRow) {
  const now = app.now();
  await tx
    .update(passwordResets)
    .set({ revokedAt: now })
    .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt), isNull(passwordResets.revokedAt)));
  const nonce = randomToken(16);
  const [reset] = await tx
    .insert(passwordResets)
    .values({
      userId: user.id,
      tokenNonce: nonce,
      tokenHash: sha256(derivedToken(app.env.AUTH_SECRET, "password_reset", nonce)),
      expiresAt: new Date(now.getTime() + RESET_TTL_MS),
    })
    .returning();
  const [delivery] = await tx
    .insert(mailDeliveries)
    .values({ organizationId: user.organizationId, kind: "password_reset", toEmail: user.email, passwordResetId: reset.id })
    .returning();
  await app.queue.sendMail(tx, delivery.publicId);
}

/** 계정이 있든 없든 같은 응답이고 걸리는 시간도 맞춘다. */
export async function requestPasswordReset(app: App, input: { email: string }, meta: Meta) {
  const started = Date.now();
  const [user] = await app.db.select().from(users).where(eq(sql`lower(${users.email})`, input.email));
  if (user && user.status === "active" && !user.isServiceAccount) {
    const { allowed } = await countHit(app.db, app.env.AUTH_SECRET, "password_reset_account", String(user.id), app.now());
    if (allowed) {
      await app.db.transaction(async (tx) => {
        await issuePasswordReset(app, tx, user);
        await audit(
          tx,
          { system: true, organizationId: user.organizationId, requestId: meta.requestId },
          { action: "auth.password_reset_requested", targetType: "user", targetId: user.publicId },
        );
      });
    }
  }
  const wait = 250 - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

export async function confirmPasswordReset(app: App, input: { token: string; newPassword: string }, meta: Meta) {
  const [row] = await app.db
    .select({ reset: passwordResets, user: users })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(eq(passwordResets.tokenHash, sha256(input.token)));
  if (!row || row.reset.usedAt || row.reset.revokedAt || row.reset.expiresAt <= app.now() || row.user.status !== "active") {
    throw fail("TOKEN_INVALID");
  }
  assertPasswordPolicy(input.newPassword, [row.user.email, row.user.name]);
  await app.db.transaction(async (tx) => {
    const used = await tx
      .update(passwordResets)
      .set({ usedAt: app.now() })
      .where(and(eq(passwordResets.id, row.reset.id), isNull(passwordResets.usedAt)))
      .returning({ id: passwordResets.id });
    if (used.length === 0) throw fail("TOKEN_INVALID");
    await setPassword(tx, row.user.id, input.newPassword);
    await tx.delete(userSessions).where(eq(userSessions.userId, row.user.id));
    const by = { system: true as const, organizationId: row.user.organizationId, actorUserId: row.user.id, requestId: meta.requestId };
    await revokeTokensOnPasswordChange(tx, app, row.user.id, by, "password_reset");
    await audit(tx, by, { action: "auth.password_reset_completed", targetType: "user", targetId: row.user.publicId });
  });
}

/** 비밀번호를 다시 확인한다. 실패는 로그인 실패와 같은 집계에 더한다. */
async function verifyIdentity(app: App, actor: Actor, input: { currentPassword: string }, meta: Meta) {
  const keys = throttleKeys(app.env.AUTH_SECRET, actor.email, meta.source);
  await assertLoginAllowed(app.db, keys, app.now());
  const [account] = await app.db.select().from(userAccounts).where(eq(userAccounts.userId, actor.userId));
  const ok = !!account && (await verifyPassword(account.password, input.currentPassword));
  if (!ok) {
    await recordLoginFailure(app.db, keys, app.now());
    await securityEvent(app.db, {
      kind: "reauth_failed",
      organizationId: actor.organizationId,
      userId: actor.userId,
      accountKeyHash: keys.account,
      sourceKeyHash: keys.source,
    });
    throw fail("INVALID_CREDENTIALS");
  }
}

export async function reauthenticate(app: App, actor: Actor, input: { currentPassword: string }, meta: Meta) {
  if (!actor.session) throw fail("TOKEN_NOT_ALLOWED");
  await verifyIdentity(app, actor, input, meta);
  await app.db.update(userSessions).set({ reauthAt: app.now() }).where(eq(userSessions.id, actor.session.id));
}

export const accountKey = (app: App, email: string) => keyedHash(app.env.AUTH_SECRET, "throttle:account", email);
