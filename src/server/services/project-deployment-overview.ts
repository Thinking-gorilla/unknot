import { and, desc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { PROJECT_ENVIRONMENTS, type EnvironmentDeployment, type OverviewDeployment, type ProjectDeploymentOverview, type ProjectEnvironment } from "@/lib/project-deployment-overview";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { deploymentRecords, releasePlanDeployments, repositoryReleasePlans } from "../db/schema";
import type { Db } from "./accounts";
import { activeLinks } from "./development";
import { iso } from "./paging";
import { findProject } from "./project-repositories";
import { branchMapOf } from "./release-branches";

type Deployment = typeof deploymentRecords.$inferSelect;
type ReleaseNote = EnvironmentDeployment["releaseNotes"][number];

const standardEnvironments: ReadonlyMap<string, ProjectEnvironment> = new Map([
  ["dev", "dev"], ["development", "dev"], ["개발", "dev"],
  ["stage", "stage"], ["staging", "stage"], ["qa", "stage"], ["test", "stage"], ["testing", "stage"], ["preprod", "stage"], ["검증", "stage"],
  ["prod", "prod"], ["production", "prod"], ["live", "prod"], ["운영", "prod"],
]);

function view(row: Deployment | undefined): OverviewDeployment | null {
  if (!row || (row.kind !== "deployment" && row.kind !== "rollback") || (row.result !== "success" && row.result !== "failure")) return null;
  return {
    id: row.publicId, kind: row.kind, result: row.result, environment: row.environment,
    ref: row.deploymentRef, version: row.releaseVersion, commitSha: row.commitSha,
    occurredAt: row.occurredAt.toISOString(), rolledBackAt: iso(row.rolledBackAt),
  };
}

/** 환경 이름마다 최신 한 건만 조회해 오래된 배포 이력에 관계없이 전체 저장소를 요약한다. */
function newestByEnvironment(db: Db, repositoryIds: number[], currentOnly: boolean) {
  const environment = sql`lower(trim(${deploymentRecords.environment}))`;
  return db.selectDistinctOn([deploymentRecords.repositoryId, environment, deploymentRecords.isProduction])
    .from(deploymentRecords)
    .where(and(
      inArray(deploymentRecords.repositoryId, repositoryIds),
      inArray(deploymentRecords.kind, ["deployment", "rollback"]),
      currentOnly ? and(eq(deploymentRecords.result, "success"), isNull(deploymentRecords.rolledBackAt)) : undefined,
    ))
    .orderBy(deploymentRecords.repositoryId, environment, deploymentRecords.isProduction, desc(deploymentRecords.occurredAt), desc(deploymentRecords.id));
}

function slotsOf(rows: Deployment[], planEnvironments: ReadonlyMap<string, ProjectEnvironment | null>) {
  const slots = new Map<string, Deployment>();
  for (const row of rows) {
    const name = row.environment?.trim().toLowerCase() ?? "";
    const environment = row.isProduction ? "prod" : standardEnvironments.get(name) ?? planEnvironments.get(`${row.repositoryId}:${name}`);
    if (!environment) continue;
    const key = `${row.repositoryId}:${environment}`;
    const previous = slots.get(key);
    const delta = previous ? row.occurredAt.getTime() - previous.occurredAt.getTime() : 0;
    if (!previous || delta > 0 || (delta === 0 && row.id > previous.id)) slots.set(key, row);
  }
  return slots;
}

export async function projectDeploymentOverview(app: App, actor: Actor, projectId: string): Promise<ProjectDeploymentOverview> {
  return app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectId);
    const links = await activeLinks(tx, project.id);
    if (!links.length) return { items: [] };
    const repositoryIds = links.map(({ repo }) => repo.id);
    const planEnvironments = new Map<string, ProjectEnvironment | null>();
    const plans = await tx.selectDistinct({
      repositoryId: repositoryReleasePlans.repositoryId,
      environment: repositoryReleasePlans.environment,
      deploymentEnvironment: repositoryReleasePlans.deploymentEnvironment,
    }).from(repositoryReleasePlans).where(and(
      eq(repositoryReleasePlans.projectId, project.id), inArray(repositoryReleasePlans.repositoryId, repositoryIds),
      isNotNull(repositoryReleasePlans.deploymentEnvironment),
    ));
    for (const plan of plans) {
      const key = `${plan.repositoryId}:${plan.deploymentEnvironment?.trim().toLowerCase()}`;
      const previous = planEnvironments.get(key);
      planEnvironments.set(key, previous === undefined || previous === plan.environment ? plan.environment : null);
    }

    const latest = slotsOf(await newestByEnvironment(tx, repositoryIds, false), planEnvironments);
    const current = slotsOf(await newestByEnvironment(tx, repositoryIds, true), planEnvironments);
    const ids = [...current.values()].filter((row) => row.kind === "deployment").map((row) => row.id);
    const notesBySlot = new Map<string, ReleaseNote[]>();
    if (ids.length) {
      const notes = await tx.select({
        deploymentId: releasePlanDeployments.deploymentId, environment: repositoryReleasePlans.environment,
        id: repositoryReleasePlans.publicId, name: repositoryReleasePlans.name, notes: repositoryReleasePlans.notes,
      }).from(releasePlanDeployments).innerJoin(repositoryReleasePlans, eq(repositoryReleasePlans.id, releasePlanDeployments.planId))
        .where(and(
          eq(repositoryReleasePlans.projectId, project.id), inArray(releasePlanDeployments.deploymentId, ids),
          eq(repositoryReleasePlans.scopeVersion, releasePlanDeployments.scopeVersion),
        )).orderBy(desc(releasePlanDeployments.linkedAt), desc(repositoryReleasePlans.id));
      for (const { deploymentId, environment, ...note } of notes) {
        const key = `${deploymentId}:${environment}`;
        const entries = notesBySlot.get(key) ?? [];
        entries.push(note);
        notesBySlot.set(key, entries);
      }
    }

    return {
      items: links.map(({ link, repo }) => {
        const branches = branchMapOf(link);
        const environments = {} as Record<ProjectEnvironment, EnvironmentDeployment>;
        for (const environment of PROJECT_ENVIRONMENTS) {
          const key = `${repo.id}:${environment}`;
          const deployed = current.get(key);
          environments[environment] = {
            configuredBranch: branches?.[environment] ?? null,
            current: view(deployed), latest: view(latest.get(key)),
            releaseNotes: notesBySlot.get(`${deployed?.id}:${environment}`) ?? [],
          };
        }
        return { repository: { id: repo.publicId, label: link.label, fullName: repo.fullName }, environments };
      }),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
