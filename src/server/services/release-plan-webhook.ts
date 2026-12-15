import { and, eq, sql } from "drizzle-orm";
import type { App } from "../app";
import { repositoryReleasePlans } from "../db/schema";

type PullRevision = { number: number; sha: string; base: string; closedWithoutMerge: boolean; at: number };

export function releasePullRevision(value: unknown): PullRevision | null {
  const pull = value as { number?: number; head?: { sha?: string }; base?: { ref?: string }; state?: string; merged?: boolean; updated_at?: string } | null;
  const at = Date.parse(pull?.updated_at ?? "");
  if (!pull || !Number.isInteger(pull.number) || pull.number! < 1 || pull.number! > 2147483647 || typeof pull.head?.sha !== "string" ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pull.head.sha) || typeof pull.base?.ref !== "string" ||
      pull.base.ref.length > 255 || !Number.isFinite(at)) return null;
  return { number: pull.number!, sha: pull.head.sha, base: pull.base.ref, closedWithoutMerge: pull.state === "closed" && pull.merged === false, at };
}

export async function invalidateReleaseQa(app: App, repositoryId: number, revision: PullRevision) {
  // Recheck the stored SHA and QA time inside the update so retries and older deliveries cannot overwrite newer QA.
  const changed = await app.db.update(repositoryReleasePlans).set({
    qa: sql`${repositoryReleasePlans.qa} || jsonb_build_object('status', 'stale', 'changes', jsonb_build_array(${revision.number}::integer))`,
    version: sql`${repositoryReleasePlans.version} + 1`, updatedAt: app.now(),
  }).where(and(
    eq(repositoryReleasePlans.repositoryId, repositoryId),
    sql`${repositoryReleasePlans.qa}->>'status' = 'passed'`,
    sql`(${repositoryReleasePlans.qa}->>'at')::timestamptz <= ${new Date(revision.at).toISOString()}::timestamptz`,
    sql`${repositoryReleasePlans.branches} @> ${JSON.stringify([{ number: revision.number }])}::jsonb`,
    sql`(${revision.closedWithoutMerge} OR ${repositoryReleasePlans.sourceBranch} <> ${revision.base}
      OR NOT (${repositoryReleasePlans.branches} @> ${JSON.stringify([{ number: revision.number, sha: revision.sha }])}::jsonb))`,
  )).returning({ id: repositoryReleasePlans.id });
  return changed.length > 0;
}
