import { and, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { DEPLOYMENT_ENVIRONMENT_DEFAULTS, type ReleaseAttempt, type ReleaseDeployment, type ReleaseStatus } from "@/lib/release-plans";
import type { App } from "../app";
import { deploymentRecords, releasePlanDeployments, repositoryReleasePlans } from "../db/schema";
import { fail } from "../http/errors";
import type { Db } from "./accounts";
import { afterCursor, cursorTime, pageOf } from "./paging";

type Deployment = typeof deploymentRecords.$inferSelect;
type Plan = typeof repositoryReleasePlans.$inferSelect;

export const deploymentEnvironmentOf = (plan: Pick<Plan, "deploymentEnvironment" | "environment">) =>
  plan.deploymentEnvironment ?? DEPLOYMENT_ENVIRONMENT_DEFAULTS[plan.environment];

const inEnvironment = (repositoryId: number, environment: string) =>
  and(eq(deploymentRecords.repositoryId, repositoryId), sql`lower(${deploymentRecords.environment}) = lower(${environment})`);

function viewDeployment(row: Deployment): ReleaseDeployment {
  return {
    id: row.publicId, kind: row.kind === "rollback" ? "rollback" : "deployment", result: row.result === "success" ? "success" : "failure",
    environment: row.environment ?? "", version: row.releaseVersion, commitSha: row.commitSha, url: row.url,
    at: row.occurredAt.toISOString(), rolledBackAt: row.rolledBackAt?.toISOString() ?? null,
  };
}

export async function attemptsByPlan(db: Db, planIds: number[]) {
  const output = new Map<number, ReleaseAttempt[]>();
  if (!planIds.length) return output;
  const rollback = alias(deploymentRecords, "release_rollback");
  const rows = await db
    .select({ link: releasePlanDeployments, deploy: deploymentRecords, rollback })
    .from(releasePlanDeployments)
    .innerJoin(deploymentRecords, eq(deploymentRecords.id, releasePlanDeployments.deploymentId))
    .leftJoin(rollback, eq(rollback.id, deploymentRecords.rolledBackById))
    .where(inArray(releasePlanDeployments.planId, planIds))
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id));
  for (const row of rows) {
    const items = output.get(row.link.planId) ?? [];
    items.push({ ...viewDeployment(row.deploy), scopeVersion: row.link.scopeVersion, evidence: row.link.evidence, rollback: row.rollback ? viewDeployment(row.rollback) : null });
    output.set(row.link.planId, items);
  }
  return output;
}

export function releaseStatus(attempts: ReleaseAttempt[], scopeVersion: number): ReleaseStatus {
  const latest = attempts[0];
  if (!latest) return "pending";
  if (latest.scopeVersion !== scopeVersion) return "scope_changed";
  if (latest.kind === "rollback") return latest.result === "success" ? "rolled_back" : "failed";
  // A rollback of an older attempt must not hide a later successful redeploy.
  const rollback = attempts.filter((attempt) => attempt.scopeVersion === scopeVersion)
    .flatMap((attempt) => attempt.rollback ? [attempt.rollback] : []);
  if (latest.rolledBackAt || rollback.some((attempt) => attempt.at > latest.at)) return "rolled_back";
  return latest.result === "success" ? "deployed" : "failed";
}

export async function lastSuccessfulDeployment(db: Db, repositoryId: number, environment: string) {
  const [row] = await db.select().from(deploymentRecords).where(and(
    inEnvironment(repositoryId, environment), inArray(deploymentRecords.kind, ["deployment", "rollback"]),
    eq(deploymentRecords.result, "success"), isNull(deploymentRecords.rolledBackAt),
  )).orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id)).limit(1);
  return row;
}

export async function releaseDeploymentOptions(app: App, plan: Plan, cursor: string | null) {
  const target = deploymentEnvironmentOf(plan);
  const current = await lastSuccessfulDeployment(app.db, plan.repositoryId, target);
  const linked = await app.db.select({ id: releasePlanDeployments.deploymentId }).from(releasePlanDeployments).where(eq(releasePlanDeployments.planId, plan.id));
  const pageSize = 20;
  const rows = await app.db.select({ row: deploymentRecords, cursorTime: cursorTime(deploymentRecords.occurredAt), cursorId: deploymentRecords.id }).from(deploymentRecords)
    .where(and(
      inEnvironment(plan.repositoryId, target), inArray(deploymentRecords.kind, ["deployment", "rollback"]),
      linked.length ? notInArray(deploymentRecords.id, linked.map(({ id }) => id)) : undefined,
      afterCursor(app.env.AUTH_SECRET, cursor, deploymentRecords.occurredAt, deploymentRecords.id),
    ))
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id)).limit(pageSize + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, pageSize);
  return { items: page.items.map(({ row }) => viewDeployment(row)), nextCursor: page.nextCursor, current: current ? viewDeployment(current) : null };
}

export async function linkReleaseDeployment(db: Db, plan: Plan, deploymentId: string, evidence: string | null, at: Date) {
  const [record] = await db.select().from(deploymentRecords).where(and(
    eq(deploymentRecords.publicId, deploymentId),
    inEnvironment(plan.repositoryId, deploymentEnvironmentOf(plan)),
    inArray(deploymentRecords.kind, ["deployment", "rollback"]),
  ));
  if (!record) throw fail("RESOURCE_NOT_FOUND");
  const matches = plan.references.length === 0 && !!record.commitSha && plan.branches.every(({ sha }) => sha === record.commitSha);
  if (record.kind === "deployment" && record.result === "success" && !matches && !evidence) throw fail("RELEASE_DEPLOYMENT_EVIDENCE_REQUIRED");
  const [added] = await db.insert(releasePlanDeployments).values({
    planId: plan.id, repositoryId: plan.repositoryId, deploymentId: record.id, scopeVersion: plan.scopeVersion,
    branches: plan.branches.map(({ number, sha }) => ({ number, sha })), evidence, linkedAt: at,
  }).onConflictDoNothing().returning({ id: releasePlanDeployments.deploymentId });
  return added ? viewDeployment(record) : null;
}

export async function deploymentCoverage(db: Db, repositoryId: number, environment: string) {
  const latest = await lastSuccessfulDeployment(db, repositoryId, environment);
  if (!latest) return { deployed: new Map<number, Set<string>>(), record: null };
  const linked = await db.select({ branches: releasePlanDeployments.branches }).from(releasePlanDeployments)
    .where(eq(releasePlanDeployments.deploymentId, latest.id));
  const deployed = new Map<number, Set<string>>();
  // Rollback evidence describes the rollback action rather than the restored scope.
  if (latest.kind === "deployment") {
    for (const { branches } of linked) {
      for (const { number, sha } of branches) {
        const seen = deployed.get(number) ?? new Set<string>();
        seen.add(sha);
        deployed.set(number, seen);
      }
    }
  }
  return { deployed, record: viewDeployment(latest) };
}
