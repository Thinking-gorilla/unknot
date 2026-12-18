import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { deploymentRecords, ticketReleaseUpdates, tickets } from "../db/schema";
import { fail } from "../http/errors";
import { text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { assertApproved } from "./approvals";
import { audit } from "./audit";
import { readinessOf, resolutionPath } from "./development";
import { assertNotDuplicate } from "./relations";
import { detailOf, findVisible, isOwner } from "./tickets";

export const releaseUpdateInput = z.strictObject({
  expectedVersion: z.number().int().min(1),
  versionName: text(100),
  summary: text(2000),
});

export async function publishedReleaseOf(db: Db, ticketId: number) {
  const [release] = await db.select().from(ticketReleaseUpdates)
    .where(eq(ticketReleaseUpdates.ticketId, ticketId))
    .orderBy(desc(ticketReleaseUpdates.publishedAt), desc(ticketReleaseUpdates.changeSetVersion)).limit(1);
  if (!release) return null;
  const [rollback] = release.deploymentIds.length ? await db.select({ id: deploymentRecords.id }).from(deploymentRecords)
    .where(and(inArray(deploymentRecords.id, release.deploymentIds), isNotNull(deploymentRecords.rolledBackAt))).limit(1) : [];
  return {
    changeSetVersion: release.changeSetVersion,
    publicUpdate: { versionName: release.versionName, summary: release.summary, verifiedAt: release.verifiedAt.toISOString(),
      publishedAt: release.publishedAt.toISOString(), rolledBack: !!rollback },
  };
}

export async function publishReleaseUpdate(app: App, actor: Actor, publicId: string, input: z.infer<typeof releaseUpdateInput>, requestId: string) {
  const id = uuid.safeParse(publicId).data;
  if (!id) throw fail("RESOURCE_NOT_FOUND");
  const updated = await app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.publicId, id), tx, true);
    if (!isOwner(actor, ticket)) throw fail("ACTION_NOT_ALLOWED");
    if (ticket.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    await assertApproved(tx, ticket.id);
    await assertNotDuplicate(tx, ticket.id);
    if (await resolutionPath(tx, ticket.id) !== "code_change") throw fail("VERIFICATION_REQUIRED", { missing: ["qa", "deploy"] });
    const ready = await readinessOf(tx, ticket);
    if (!ready.deploy) throw fail("VERIFICATION_REQUIRED", { missing: ready.qa ? ["deploy"] : ["qa", "deploy"], repositories: ready.missing.map((repo) => repo.label) });
    const verifications = ready.repositories.flatMap(({ verification }) => verification ? [verification] : []);
    const data = {
      versionName: input.versionName, summary: input.summary, publishedAt: app.now(), publishedBy: actor.userId,
      verifiedAt: new Date(Math.max(...verifications.map((v) => v.verifiedAt.getTime()))),
      deploymentIds: [...new Set(verifications.flatMap((v) => v.deploymentRecordId ? [v.deploymentRecordId] : []))],
    };
    await tx.insert(ticketReleaseUpdates).values({ ticketId: ticket.id, changeSetVersion: ticket.changeSetVersion, ...data })
      .onConflictDoUpdate({ target: [ticketReleaseUpdates.ticketId, ticketReleaseUpdates.changeSetVersion], set: {
        ...data, publishedAt: sql`case when ${ticketReleaseUpdates.verifiedAt} = ${data.verifiedAt.toISOString()}::timestamptz
          and ${ticketReleaseUpdates.deploymentIds} = excluded.deployment_ids then ${ticketReleaseUpdates.publishedAt} else excluded.published_at end`,
      } });
    await audit(tx, { actor, requestId }, { action: "ticket.release_published", targetType: "ticket", targetId: ticket.publicId,
      after: { changeSetVersion: ticket.changeSetVersion, versionName: data.versionName } });
    const [saved] = await tx.update(tickets).set({ version: ticket.version + 1, updatedAt: data.publishedAt }).where(eq(tickets.id, ticket.id)).returning();
    return saved;
  });
  return detailOf(app, actor, updated);
}
