import { eq, sql } from "drizzle-orm";
import type { ViewMode } from "@/lib/view-mode";
import type { App } from "../app";
import { apiTokens, organizations, userSessions, users, type Role, type TokenScope } from "../db/schema";
import { fail } from "../http/errors";
import { sha256 } from "../security/keys";
import { securityEvent } from "../services/audit";
import { enforceLimit } from "../services/rate-limit";

export type Actor = {
  userId: number;
  userPublicId: string;
  organizationId: number;
  organizationName: string;
  role: Role;
  customerId: number | null;
  allCustomers: boolean;
  viewMode: ViewMode;
  name: string;
  email: string;
  isServiceAccount: boolean;
  via: "web" | "api" | "mcp";
  session?: { id: number; reauthAt: Date | null; expiresAt: Date; idleExpiresAt: Date };
  token?: { id: number; publicId: string; name: string; scopes: TokenScope[]; expiresAt: Date; allowMcp: boolean };
};

export const isStaff = (role: Role) => role === "admin" || role === "agent";
export const isCustomerRole = (role: Role) => role === "customer" || role === "customer_admin";

const HOUR = 3600_000;
// 세션 한도. 직원은 12시간 미사용 또는 7일, 고객은 14일 미사용 또는 30일(코드·상태 정의서 7장).
export const sessionLimits = (role: Role) =>
  isCustomerRole(role) ? { idle: 14 * 24 * HOUR, max: 30 * 24 * HOUR } : { idle: 12 * HOUR, max: 7 * 24 * HOUR };
export const REAUTH_WINDOW_MS = 10 * 60_000;
export const TOKEN_PREFIX = "unk_";

type UserRow = typeof users.$inferSelect;
const baseActor = (user: UserRow, org: typeof organizations.$inferSelect) => ({
  userId: user.id,
  userPublicId: user.publicId,
  organizationId: user.organizationId,
  organizationName: org.name,
  role: user.role,
  customerId: user.customerId,
  allCustomers: user.allCustomers,
  viewMode: user.viewMode,
  name: user.name,
  email: user.email,
  isServiceAccount: user.isServiceAccount,
});

/**
 * 인증 라이브러리의 세션 조회. 세션이 없거나 끝났으면 null.
 * 조회 자체가 실패하면(DB 장애 등) 던진다. 삼키면 장애가 "로그인 안 됨"(401)으로 보여
 * 화면이 사용자를 로그인으로 내보내고, 장애는 로그에 남지 않는다.
 */
export async function librarySession(app: App, headers: Headers) {
  try {
    return await app.auth.api.getSession({ headers });
  } catch (error) {
    // 라이브러리는 세션이 없다는 뜻의 거절을 4xx 로, 그 밖의 실패를 5xx 로 던진다.
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) return null;
    throw error;
  }
}

/** 최근 10분 안에 비밀번호를 다시 확인한 세션인지(API 명세 2.9). 토큰 요청은 세션이 없어 언제나 거절된다. */
export function assertRecentReauth(app: App, actor: Actor) {
  const at = actor.session?.reauthAt?.getTime() ?? 0;
  if (app.now().getTime() - at > REAUTH_WINDOW_MS) throw fail("REAUTH_REQUIRED");
}

/** 세션 쿠키로 사용자를 찾는다. 끝난 세션, 한도를 넘은 세션, 비활성 계정은 null. 조회 실패는 던진다. */
export async function resolveSession(app: App, headers: Headers, { touch = true } = {}): Promise<Actor | null> {
  if (!headers.get("cookie")) return null;
  const found = await librarySession(app, headers);
  if (!found) return null;
  const sessionId = Number(found.session.id);
  const [row] = await app.db
    .select({ session: userSessions, user: users, org: organizations })
    .from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .innerJoin(organizations, eq(organizations.id, users.organizationId))
    .where(eq(userSessions.id, sessionId));
  if (!row) return null;
  const now = app.now().getTime();
  const limits = sessionLimits(row.user.role);
  const maxAt = row.session.createdAt.getTime() + limits.max;
  const idleAt = row.session.lastSeenAt.getTime() + limits.idle;
  if (row.user.status !== "active" || row.user.isServiceAccount || now >= maxAt || now >= idleAt) {
    await app.db.delete(userSessions).where(eq(userSessions.id, sessionId));
    return null;
  }
  let lastSeen = row.session.lastSeenAt.getTime();
  if (touch && now - lastSeen > 60_000) {
    await app.db.update(userSessions).set({ lastSeenAt: new Date(now) }).where(eq(userSessions.id, sessionId));
    lastSeen = now;
  }
  return {
    ...baseActor(row.user, row.org),
    via: "web",
    session: {
      id: sessionId,
      reauthAt: row.session.reauthAt,
      expiresAt: new Date(maxAt),
      idleExpiresAt: new Date(Math.min(maxAt, lastSeen + limits.idle)),
    },
  };
}

export function bearerToken(headers: Headers) {
  const value = headers.get("authorization");
  const token = value?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return token?.startsWith(TOKEN_PREFIX) ? token : null;
}

function cidrContains(cidr: string, source: string) {
  const [network, bitsText] = cidr.split("/");
  const ip = source.replace("::/64", "::");
  const toBits = (value: string) => {
    if (value.includes(":")) {
      const [head, tail = ""] = value.split("::");
      const left = head ? head.split(":") : [];
      const right = tail ? tail.split(":") : [];
      const full = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
      return full.map((part) => parseInt(part || "0", 16).toString(2).padStart(16, "0")).join("");
    }
    return value.split(".").map((part) => Number(part).toString(2).padStart(8, "0")).join("");
  };
  const a = toBits(network);
  const b = toBits(ip);
  if (a.length !== b.length) return false;
  const bits = bitsText === undefined ? a.length : Number(bitsText);
  return a.slice(0, bits) === b.slice(0, bits);
}

/**
 * 토큰 인증의 1~3단계(API 명세 10.1): 토큰이 살아 있고, 계정이 활성이고, 요청 한도 안이다.
 * 경로 허용(4)과 허용 범위(5)는 부르는 쪽이 본다.
 */
export async function authenticateToken(app: App, token: string, via: "api" | "mcp", source: string): Promise<Actor> {
  const [row] = await app.db
    .select({ token: apiTokens, user: users, org: organizations })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(organizations, eq(organizations.id, users.organizationId))
    .where(eq(apiTokens.tokenHash, sha256(token)));
  const now = app.now();
  if (!row || row.token.revokedAt || row.token.expiresAt <= now || row.user.status !== "active") {
    await securityEvent(app.db, {
      kind: "token_rejected",
      organizationId: row?.user.organizationId ?? null,
      apiTokenId: row?.token.id ?? null,
      detail: { reason: !row ? "unknown" : row.token.revokedAt ? "revoked" : row.user.status !== "active" ? "inactive" : "expired" },
    });
    throw fail("AUTH_REQUIRED");
  }
  const cidrs = row.token.allowedCidrs ?? [];
  if (cidrs.length > 0 && !cidrs.some((cidr) => cidrContains(cidr, source))) {
    await securityEvent(app.db, { kind: "token_source_denied", organizationId: row.user.organizationId, apiTokenId: row.token.id });
    throw fail("AUTH_REQUIRED");
  }
  await enforceLimit(app.db, app.env.AUTH_SECRET, "api_token", String(row.token.id), now);
  if (!row.token.lastUsedAt || now.getTime() - row.token.lastUsedAt.getTime() > 60_000 || row.token.lastUsedVia !== via) {
    await app.db.update(apiTokens).set({ lastUsedAt: now, lastUsedVia: via }).where(eq(apiTokens.id, row.token.id));
  }
  return {
    ...baseActor(row.user, row.org),
    via,
    token: {
      id: row.token.id,
      publicId: row.token.publicId,
      name: row.token.name,
      scopes: row.token.scopes,
      expiresAt: row.token.expiresAt,
      allowMcp: row.token.allowMcp,
    },
  };
}

/** 토큰의 허용 범위 검사(5단계). needed 가운데 하나라도 있으면 된다. */
export async function requireScope(app: App, actor: Actor, needed: TokenScope[]) {
  if (!actor.token || needed.some((scope) => actor.token!.scopes.includes(scope))) return;
  await securityEvent(app.db, {
    kind: "token_scope_denied",
    organizationId: actor.organizationId,
    apiTokenId: actor.token.id,
    detail: { needed },
  });
  throw fail("SCOPE_REQUIRED", { scope: needed[0] });
}

/** 범위와 상관없이 토큰으로 할 수 없는 동작(API 명세 10.3). */
export async function denyToken(app: App, actor: Actor, what: string): Promise<never> {
  await securityEvent(app.db, {
    kind: "token_action_denied",
    organizationId: actor.organizationId,
    apiTokenId: actor.token?.id ?? null,
    detail: { what },
  });
  throw fail("TOKEN_NOT_ALLOWED");
}

export const sqlNow = sql`now()`;
