import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { loginThrottles } from "../db/schema";
import { fail } from "../http/errors";
import { keyedHash } from "../security/keys";

// 로그인 실패 처리(코드·상태 정의서 2.2).
const FORGET_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;
const DELAY_FROM = 5;
const PAIR_LOCK_AT = 10;
const SOURCE_LOCK_AT = 30;

export type ThrottleKeys = { account: string; source: string; pair: string };

export const throttleKeys = (secret: string, email: string, source: string): ThrottleKeys => ({
  account: keyedHash(secret, "throttle:account", email.trim().toLowerCase()),
  source: keyedHash(secret, "throttle:source", source),
  pair: keyedHash(secret, "throttle:pair", `${email.trim().toLowerCase()}\n${source}`),
});

const rowsOf = (keys: ThrottleKeys) =>
  [
    ["account", keys.account],
    ["source", keys.source],
    ["account_source", keys.pair],
  ] as const;

/** 막혀 있거나 기다려야 하면 LOGIN_LOCKED 를 던진다. 올바른 비밀번호도 이 검사 뒤에만 확인한다. */
export async function assertLoginAllowed(db: Database, keys: ThrottleKeys, now: Date) {
  const rows = await db
    .select()
    .from(loginThrottles)
    .where(inArray(loginThrottles.keyHash, [keys.account, keys.source, keys.pair]));
  let retryAt = 0;
  for (const row of rows) {
    if (now.getTime() - row.lastFailedAt.getTime() > FORGET_MS && !(row.lockedUntil && row.lockedUntil > now)) continue;
    retryAt = Math.max(retryAt, row.lockedUntil?.getTime() ?? 0, row.nextAllowedAt?.getTime() ?? 0);
  }
  if (retryAt > now.getTime()) throw fail("LOGIN_LOCKED", { retryAt: new Date(retryAt) });
}

/** 실패 한 번을 세 기준에 더한다. 이번 실패로 쌍이 막혔으면 true. */
export async function recordLoginFailure(db: Database, keys: ThrottleKeys, now: Date) {
  let lockedPair = false;
  for (const [scope, keyHash] of rowsOf(keys)) {
    const [row] = await db
      .insert(loginThrottles)
      .values({ scope, keyHash, failedCount: 1, lastFailedAt: now })
      .onConflictDoUpdate({
        target: [loginThrottles.scope, loginThrottles.keyHash],
        set: {
          failedCount: sql`case when ${loginThrottles.lastFailedAt} < ${new Date(now.getTime() - FORGET_MS)} then 1 else ${loginThrottles.failedCount} + 1 end`,
          lastFailedAt: now,
        },
      })
      .returning({ count: loginThrottles.failedCount });
    const lockAt = scope === "account_source" ? PAIR_LOCK_AT : scope === "source" ? SOURCE_LOCK_AT : Infinity;
    const locked = row.count >= lockAt;
    // 5회째 2초, 그 뒤 실패마다 두 배(최대 32초). 발신지 기준에는 지연을 걸지 않는다.
    const delay = scope !== "source" && row.count >= DELAY_FROM ? Math.min(32, 2 ** (row.count - DELAY_FROM + 1)) * 1000 : 0;
    await db
      .update(loginThrottles)
      .set({
        nextAllowedAt: delay ? new Date(now.getTime() + delay) : null,
        lockedUntil: locked ? new Date(now.getTime() + LOCK_MS) : null,
      })
      .where(and(eq(loginThrottles.scope, scope), eq(loginThrottles.keyHash, keyHash)));
    if (locked && scope === "account_source" && row.count === lockAt) lockedPair = true;
  }
  return lockedPair;
}

/** 세션을 발급할 때만 부른다. 계정 기준과 쌍 기준을 지운다. */
export async function clearLoginFailures(db: Database, keys: ThrottleKeys) {
  await db.delete(loginThrottles).where(inArray(loginThrottles.keyHash, [keys.account, keys.pair]));
}
