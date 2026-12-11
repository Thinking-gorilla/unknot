import { sql } from "drizzle-orm";
import { rateLimitBuckets, type RateScope } from "../db/schema";
import { fail } from "../http/errors";
import { keyedHash } from "../security/keys";
import type { Db } from "./accounts";

// 구간(초)과 한도. 코드·상태 정의서 5장.
export const LIMITS: Record<RateScope, { seconds: number; limit: number }> = {
  public_form_source: { seconds: 600, limit: 5 },
  public_form: { seconds: 3600, limit: 60 },
  widget_source: { seconds: 600, limit: 5 },
  widget_project: { seconds: 3600, limit: 60 },
  auth_source: { seconds: 600, limit: 30 },
  password_reset_account: { seconds: 3600, limit: 3 },
  api_token: { seconds: 60, limit: 120 },
  public_upload_source: { seconds: 600, limit: 10 },
  public_upload_form: { seconds: 3600, limit: 200 },
  public_read_source: { seconds: 60, limit: 60 },
};

/** 한 건을 세고, 한도 안이면 true. 고정 구간 방식이다. */
export async function countHit(db: Db, secret: string, scope: RateScope, key: string, now: Date) {
  const { seconds, limit } = LIMITS[scope];
  const windowStart = new Date(Math.floor(now.getTime() / (seconds * 1000)) * seconds * 1000);
  const [row] = await db
    .insert(rateLimitBuckets)
    .values({ scope, keyHash: keyedHash(secret, `rate:${scope}`, key), windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimitBuckets.scope, rateLimitBuckets.keyHash, rateLimitBuckets.windowStart],
      set: { count: sql`${rateLimitBuckets.count} + 1` },
    })
    .returning({ count: rateLimitBuckets.count });
  return { allowed: row.count <= limit, retryAt: new Date(windowStart.getTime() + seconds * 1000) };
}

/** 한도를 넘으면 RATE_LIMITED 를 던진다. */
export async function enforceLimit(db: Db, secret: string, scope: RateScope, key: string, now: Date) {
  const result = await countHit(db, secret, scope, key, now);
  if (!result.allowed) throw fail("RATE_LIMITED", { retryAt: result.retryAt });
}
