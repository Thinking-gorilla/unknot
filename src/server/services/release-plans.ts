import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  DEPLOYMENT_ENVIRONMENT_DEFAULTS, MAX_RELEASE_BRANCHES, MAX_RELEASE_NOTES, RELEASE_ENVIRONMENTS, type ReleaseAttempt, type ReleaseCandidate,
  type ReleaseGroup, type ReleaseKind, type ReleasePlan, type ReleasePromotion, type ReleaseQa, type ReleaseReference,
} from "@/lib/release-plans";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { githubRepositories, projectRepositories, releasePlanDeployments, repositoryReleasePlans } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import type { GitHubReleasePull } from "../integrations/github";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { usableRepo, type RepoLink } from "./development";
import { afterCursor, cursorTime, pageOf } from "./paging";
import { findLink, findProject, isProjectOwner, isRepoOwner } from "./project-repositories";
import { branchMapOf, readReleaseGitHub, releaseBranchColumns, releaseBranchesInput, verifyReleaseBranches } from "./release-branches";
import { attemptsByPlan, deploymentCoverage, deploymentEnvironmentOf, linkReleaseDeployment, releaseDeploymentOptions, releaseStatus } from "./release-deployments";

const version = z.number().int().positive();
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const pullNumber = z.number().int().min(1).max(2147483647);
const safeText = (length: number) => text(length).refine((value) => !value.includes("\0"));
const referenceInput = z.strictObject({ kind: z.enum(["commit", "tag", "configuration"]), ref: safeText(255), reason: safeText(1000) })
  .refine((value) => value.kind !== "commit" || sha.safeParse(value.ref).success, { path: ["ref"] });
const planFields = {
  name: safeText(100),
  notes: z.string().max(MAX_RELEASE_NOTES).refine((notes) => !notes.includes("\0")),
  branches: z.array(z.strictObject({ number: pullNumber, sha })).max(MAX_RELEASE_BRANCHES),
  references: z.array(referenceInput).max(20).optional(),
  groupName: safeText(100).nullable().optional(),
  deploymentEnvironment: safeText(100).optional(),
  promotionReason: z.string().trim().max(1000).refine((value) => !value.includes("\0")).optional(),
};

export const branchSettingsInput = z.strictObject({ expectedVersion: version, releaseBranches: releaseBranchesInput });
export const createPlanInput = z.strictObject({
  ...planFields, environment: z.enum(RELEASE_ENVIRONMENTS), expectedRepositoryVersion: version, kind: z.enum(["standard", "hotfix"]).optional(),
  fromStage: z.strictObject({ id: uuid, version }).optional(),
});
export const updatePlanInput = z.strictObject({ ...planFields, expectedVersion: version });
export const releaseActionInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("check"), expectedVersion: version }),
  z.strictObject({ action: z.literal("qa"), expectedVersion: version, status: z.enum(["passed", "failed"]), note: safeText(1000) }),
  z.strictObject({ action: z.literal("deployment"), expectedVersion: version, deploymentId: uuid, evidence: safeText(1000).optional() }),
  z.strictObject({ action: z.literal("merge_back"), expectedVersion: version, number: pullNumber, note: safeText(1000) }),
]);

type PlanRow = typeof repositoryReleasePlans.$inferSelect;
type Scope = { sourceBranch: string; excludedBranches: Set<string> };
type PlanWrite =
  | { kind: "create"; body: z.infer<typeof createPlanInput> }
  | { kind: "update"; releaseId: string; body: z.infer<typeof updatePlanInput> };

function view(row: PlanRow, attempts: ReleaseAttempt[] = []): ReleasePlan {
  const { publicId, environment, sourceBranch, targetBranch, name, notes, branches, version, updatedAt } = row;
  return {
    id: publicId, environment, sourceBranch, targetBranch, name, notes, branches, version, updatedAt: updatedAt.toISOString(),
    deploymentEnvironment: deploymentEnvironmentOf(row), kind: row.kind, groupName: row.groupName, references: row.references,
    promotion: row.promotion, qa: row.qa, scopeVersion: row.scopeVersion, mergeBackBranch: row.mergeBackBranch, mergeBack: row.mergeBack,
    attempts, status: releaseStatus(attempts, row.scopeVersion),
  };
}

async function writeContext(db: Db, actor: Actor, projectId: string, repositoryId: string, mode: "settings" | "plan", lock = false) {
  const project = await findProject(db, actor, projectId, lock);
  const { link, repo } = await findLink(db, project, repositoryId, { lock, activeOnly: true });
  const manager = await isProjectOwner(db, actor, project.id);
  if (!manager && (mode === "settings" || !(await isRepoOwner(db, actor, link.id)))) throw fail("ACTION_NOT_ALLOWED");
  return { project, link, repo };
}

const inRepository = (link: RepoLink) =>
  and(eq(repositoryReleasePlans.projectId, link.projectId), eq(repositoryReleasePlans.repositoryId, link.repositoryId));

async function findPlan(db: Db, link: RepoLink, releaseId: string, lock = false) {
  const id = uuid.safeParse(releaseId);
  if (!id.success) throw fail("RESOURCE_NOT_FOUND");
  const query = db.select().from(repositoryReleasePlans).where(and(inRepository(link), eq(repositoryReleasePlans.publicId, id.data)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function listPlans(app: App, actor: Actor, projectId: string, repositoryId: string, cursor: string | null, limit: number) {
  const project = await findProject(app.db, actor, projectId);
  const { link } = await findLink(app.db, project, repositoryId);
  const secret = app.env.AUTH_SECRET;
  const rows = await app.db
    .select({ row: repositoryReleasePlans, cursorTime: cursorTime(repositoryReleasePlans.createdAt), cursorId: repositoryReleasePlans.id })
    .from(repositoryReleasePlans)
    .where(and(inRepository(link), afterCursor(secret, cursor, repositoryReleasePlans.createdAt, repositoryReleasePlans.id)))
    .orderBy(desc(repositoryReleasePlans.createdAt), desc(repositoryReleasePlans.id))
    .limit(limit + 1);
  const page = pageOf(secret, rows, limit);
  const attempts = await attemptsByPlan(app.db, page.items.map(({ row }) => row.id));
  return { items: page.items.map(({ row }) => view(row, attempts.get(row.id))), nextCursor: page.nextCursor };
}

export async function saveBranchSettings(app: App, actor: Actor, projectId: string, repositoryId: string, input: z.infer<typeof branchSettingsInput>, requestId: string) {
  const current = await writeContext(app.db, actor, projectId, repositoryId, "settings");
  if (current.link.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
  await verifyReleaseBranches(app, current.repo.id, input.releaseBranches);
  return app.db.transaction(async (tx) => {
    const { project, link, repo } = await writeContext(tx, actor, projectId, repositoryId, "settings", true);
    if (link.id !== current.link.id || link.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (!(await usableRepo(tx, repo.id))) throw fail("REPOSITORY_NOT_USABLE");
    const nextVersion = link.version + 1;
    await tx.update(projectRepositories)
      .set({ ...releaseBranchColumns(input.releaseBranches), version: nextVersion, updatedAt: app.now() })
      .where(eq(projectRepositories.id, link.id));
    await audit(tx, { actor, requestId }, {
      action: "project.repository_release_branches_changed",
      targetType: "project_repository",
      targetId: repo.publicId,
      before: { projectId: project.publicId, releaseBranches: branchMapOf(link) },
      after: { projectId: project.publicId, releaseBranches: input.releaseBranches },
    });
    return { releaseBranches: input.releaseBranches, version: nextVersion };
  });
}

function releaseScope(link: RepoLink, plan?: Pick<PlanRow, "sourceBranch" | "targetBranch">, kind?: ReleaseKind): Scope {
  const configured = branchMapOf(link);
  const sourceBranch = plan?.sourceBranch ?? (kind === "hotfix" ? configured?.prod : configured?.dev);
  if (!sourceBranch) throw fail("RELEASE_BRANCHES_REQUIRED");
  const excludedBranches = new Set(configured ? Object.values(configured) : []);
  excludedBranches.add(sourceBranch);
  if (plan) excludedBranches.add(plan.targetBranch);
  return { sourceBranch, excludedBranches };
}

function candidateOf(pull: GitHubReleasePull, scope: Scope): ReleaseCandidate | null {
  if (pull.isCrossRepository || pull.baseRefName !== scope.sourceBranch || scope.excludedBranches.has(pull.headRefName) ||
    (pull.state !== "OPEN" && pull.state !== "MERGED") || !sha.safeParse(pull.headRefOid).success) return null;
  return { number: pull.number, branch: pull.headRefName, sha: pull.headRefOid, title: pull.title, state: pull.state === "MERGED" ? "merged" : "open" };
}

export async function listCandidates(app: App, actor: Actor, projectId: string, repositoryId: string, query: URLSearchParams) {
  const cursor = query.get("cursor");
  const releaseId = query.get("releaseId");
  const stageId = query.get("stageId");
  const kind = query.get("kind") === "hotfix" ? "hotfix" : "standard";
  const environment = query.get("environment") === "prod" || kind === "hotfix" ? "prod" : "stage";
  const requestedEnvironment = query.get("deploymentEnvironment");
  if ((cursor && cursor.length > 500) || (requestedEnvironment !== null && !safeText(100).safeParse(requestedEnvironment).success)) throw fail("INVALID_REQUEST");
  const { link, repo } = await writeContext(app.db, actor, projectId, repositoryId, "plan");
  const plan = releaseId ? await findPlan(app.db, link, releaseId) : undefined;
  const stage = stageId ? await findPlan(app.db, link, stageId) : undefined;
  if (stage && stage.environment !== "stage") throw invalid("stageId", "NOT_ALLOWED");
  const scope = releaseScope(link, plan ?? stage, kind);
  const deploymentEnvironment = requestedEnvironment ?? (plan ? deploymentEnvironmentOf(plan) : DEPLOYMENT_ENVIRONMENT_DEFAULTS[environment]);
  const [{ pulls, nextCursor }, coverage] = await Promise.all([
    readReleaseGitHub(app, repo.id, (github, installation, fullName) => github.listReleasePulls(installation, fullName, scope.sourceBranch, cursor)),
    deploymentCoverage(app.db, repo.id, deploymentEnvironment),
  ]);
  const candidates = pulls.flatMap((pull) => {
    const candidate = candidateOf(pull, scope);
    if (!candidate) return [];
    const mergeSha = sha.safeParse(pull.mergeCommit?.oid).data;
    return [{
      candidate, compareSha: mergeSha ?? candidate.sha,
      alreadyDeployed: coverage.deployed.get(candidate.number)?.has(candidate.sha) === true || coverage.record?.commitSha === candidate.sha,
    }];
  });
  const deployedSha = sha.safeParse(coverage.record?.commitSha).data;
  let comparisonUnavailable = false;
  if (deployedSha) {
    const pending = candidates.filter((item) => !item.alreadyDeployed);
    if (pending.length) {
      await readReleaseGitHub(app, repo.id, async (github, installation, fullName) => {
        for (let i = 0; i < pending.length; i += 8) {
          const batch = pending.slice(i, i + 8);
          await Promise.all(batch.map(async (item) => {
            const status = await github.compareCommits(installation, fullName, item.compareSha, deployedSha).catch(() => null);
            if (!status) comparisonUnavailable = true;
            item.alreadyDeployed = status === "ahead" || status === "identical";
          }));
        }
      });
    }
  }
  return {
    items: candidates.map(({ candidate, alreadyDeployed }) => ({ ...candidate, alreadyDeployed })), nextCursor,
    deployment: coverage.record, comparisonUnavailable,
  };
}

async function verifySelection(app: App, link: RepoLink, selections: z.infer<typeof planFields.branches>, scope: Scope, previous: ReleaseCandidate[]) {
  if (new Set(selections.map((item) => item.number)).size !== selections.length) throw invalid("branches", "DUPLICATE");
  const stored = new Map(previous.map((branch) => [branch.number, branch]));
  const needsLookup = selections.filter((item) => stored.get(item.number)?.sha !== item.sha);
  if (needsLookup.length) {
    const pulls = await readReleaseGitHub(app, link.repositoryId, (github, installation, repo) =>
      github.getReleasePulls(installation, repo, needsLookup.map((item) => item.number)),
    );
    const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
    for (const selected of needsLookup) {
      const pull = byNumber.get(selected.number);
      const candidate = pull ? candidateOf(pull, scope) : null;
      if (!candidate || candidate.sha !== selected.sha) throw fail("RELEASE_CANDIDATE_CHANGED");
      stored.set(selected.number, candidate);
    }
  }
  const branches = selections.map(({ number }) => stored.get(number)!);
  if (new Set(branches.map((branch) => branch.branch)).size !== branches.length) throw invalid("branches", "DUPLICATE");
  return { branches, usedGitHub: needsLookup.length > 0 };
}

function scopeKeys(branches: ReleaseCandidate[], references: ReleaseReference[]) {
  return [
    ...branches.map(({ number, sha }) => `pr:${number}:${sha}`),
    ...references.map(({ kind, ref, reason }) => JSON.stringify([kind, ref, reason])),
  ].sort();
}

function sameScope(a: { branches: ReleaseCandidate[]; references: ReleaseReference[] }, b: typeof a) {
  return JSON.stringify(scopeKeys(a.branches, a.references)) === JSON.stringify(scopeKeys(b.branches, b.references));
}

export async function savePlan(app: App, actor: Actor, projectId: string, repositoryId: string, request: PlanWrite, requestId: string) {
  const initial = await writeContext(app.db, actor, projectId, repositoryId, "plan");
  let old: PlanRow | undefined;
  let stage: PlanRow | undefined;
  let target: Pick<PlanRow, "environment" | "sourceBranch" | "targetBranch" | "kind" | "mergeBackBranch">;
  let promotion: ReleasePromotion | null = null;
  if (request.kind === "create") {
    const configured = branchMapOf(initial.link);
    if (!configured) throw fail("RELEASE_BRANCHES_REQUIRED");
    if (initial.link.version !== request.body.expectedRepositoryVersion) throw fail("VERSION_CONFLICT");
    const { environment } = request.body;
    const kind = request.body.kind ?? "standard";
    if (kind === "hotfix" && environment !== "prod") throw invalid("environment", "NOT_ALLOWED");
    if (request.body.fromStage) {
      if (environment !== "prod" || kind !== "standard") throw invalid("fromStage", "NOT_ALLOWED");
      stage = await findPlan(app.db, initial.link, request.body.fromStage.id);
      if (stage.environment !== "stage") throw invalid("fromStage", "NOT_ALLOWED");
      if (stage.version !== request.body.fromStage.version) throw fail("VERSION_CONFLICT");
      promotion = { stageId: stage.publicId, stageName: stage.name, branches: stage.branches, references: stage.references, reason: "" };
    }
    target = {
      environment, kind, sourceBranch: kind === "hotfix" ? configured.prod : (stage?.sourceBranch ?? configured.dev),
      targetBranch: configured[environment], mergeBackBranch: kind === "hotfix" ? configured.dev : null,
    };
  } else {
    old = await findPlan(app.db, initial.link, request.releaseId);
    if (old.version !== request.body.expectedVersion) throw fail("VERSION_CONFLICT");
    const { environment, sourceBranch, targetBranch, kind, mergeBackBranch } = old;
    target = { environment, sourceBranch, targetBranch, kind, mergeBackBranch };
    promotion = old.promotion;
  }
  const input = request.body;
  if (target.kind === "standard" && target.sourceBranch === target.targetBranch) throw invalid("fromStage", "NOT_ALLOWED");
  const references = input.references ?? old?.references ?? stage?.references ?? [];
  if (!input.branches.length && !references.length) throw invalid("branches", "REQUIRED");
  if (new Set(references.map(({ kind, ref }) => JSON.stringify([kind, ref]))).size !== references.length) throw invalid("references", "DUPLICATE");
  const { branches, usedGitHub } = await verifySelection(app, initial.link, input.branches, releaseScope(initial.link, target), old?.branches ?? stage?.branches ?? []);
  const changed = !!old && !sameScope(old, { branches, references });
  if (promotion) {
    const reason = input.promotionReason ?? promotion.reason;
    if (!sameScope(promotion, { branches, references }) && !reason) throw invalid("promotionReason", "REQUIRED");
    promotion = { ...promotion, reason };
  }
  const groupName = input.groupName !== undefined ? input.groupName : old?.groupName ?? stage?.groupName ?? null;
  const deploymentEnvironment = input.deploymentEnvironment ?? old?.deploymentEnvironment ?? null;
  return app.db.transaction(async (tx) => {
    const { project, repo, link } = await writeContext(tx, actor, projectId, repositoryId, "plan", true);
    if (link.id !== initial.link.id || link.version !== initial.link.version) throw fail("VERSION_CONFLICT");
    const current = old ? await findPlan(tx, link, old.publicId, true) : undefined;
    if (current?.version !== old?.version) throw fail("VERSION_CONFLICT");
    if (stage && (await findPlan(tx, link, stage.publicId)).version !== stage.version) throw fail("VERSION_CONFLICT");
    if (usedGitHub && !(await usableRepo(tx, repo.id))) throw fail("REPOSITORY_NOT_USABLE");
    if (current && deploymentEnvironment && deploymentEnvironmentOf(current).toLowerCase() !== deploymentEnvironment.toLowerCase()) {
      const [attempt] = await tx.select({ planId: releasePlanDeployments.planId }).from(releasePlanDeployments).where(eq(releasePlanDeployments.planId, current.id)).limit(1);
      if (attempt) throw invalid("deploymentEnvironment", "IN_USE");
    }
    const [duplicate] = await tx.select({ id: repositoryReleasePlans.id }).from(repositoryReleasePlans).where(and(
      inRepository(link), eq(repositoryReleasePlans.environment, target.environment), eq(repositoryReleasePlans.name, input.name),
      current ? ne(repositoryReleasePlans.id, current.id) : undefined,
    ));
    if (duplicate) throw invalid("name", "DUPLICATE");
    if (groupName) {
      const [existing] = await tx.select({ id: repositoryReleasePlans.id }).from(repositoryReleasePlans).where(and(
        inRepository(link), eq(repositoryReleasePlans.environment, target.environment), eq(repositoryReleasePlans.groupName, groupName),
        current ? ne(repositoryReleasePlans.id, current.id) : undefined,
      ));
      if (existing) throw invalid("groupName", "DUPLICATE");
    }
    const now = app.now();
    const qa = changed && current?.qa ? { ...current.qa, status: "stale" as const } : current?.qa;
    const content = { name: input.name, notes: input.notes, branches, references, promotion, groupName, deploymentEnvironment, updatedAt: now };
    const [saved] = current
      ? await tx.update(repositoryReleasePlans).set({
        ...content, version: current.version + 1, scopeVersion: current.scopeVersion + Number(changed), qa, mergeBack: changed ? null : current.mergeBack,
      }).where(eq(repositoryReleasePlans.id, current.id)).returning()
      : await tx.insert(repositoryReleasePlans).values({
        ...content, ...target, organizationId: actor.organizationId, projectId: project.id, repositoryId: repo.id, createdAt: now,
      }).returning();
    await audit(tx, { actor, requestId }, {
      action: current ? "project.repository_release_updated" : "project.repository_release_created",
      targetType: "project_repository",
      targetId: repo.publicId,
      before: current ? { name: current.name, branches: current.branches, version: current.version } : undefined,
      after: {
        projectId: project.publicId, releaseId: saved.publicId, name: saved.name, ...target, branches, version: saved.version,
        references, groupName, promotedFrom: promotion?.stageId, notesChanged: saved.notes !== (current?.notes ?? ""),
      },
    });
    return view(saved, (await attemptsByPlan(tx, [saved.id])).get(saved.id));
  });
}

export async function deploymentOptions(app: App, actor: Actor, projectId: string, repositoryId: string, releaseId: string, cursor: string | null) {
  const project = await findProject(app.db, actor, projectId);
  const { link } = await findLink(app.db, project, repositoryId);
  return releaseDeploymentOptions(app, await findPlan(app.db, link, releaseId), cursor);
}

export async function applyReleaseAction(
  app: App, actor: Actor, projectId: string, repositoryId: string, releaseId: string, input: z.infer<typeof releaseActionInput>, requestId: string,
) {
  const { link, repo } = await writeContext(app.db, actor, projectId, repositoryId, "plan");
  const original = await findPlan(app.db, link, releaseId);
  if (original.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
  let changes: number[] = [];
  let mergeBackSha: string | undefined;
  if ((input.action === "check" || (input.action === "qa" && input.status === "passed")) && original.branches.length) {
    const scope = releaseScope(link, original);
    const pulls = await readReleaseGitHub(app, repo.id, (github, installation, fullName) =>
      github.getReleasePulls(installation, fullName, original.branches.map(({ number }) => number)),
    );
    const current = new Map(pulls.map((pull) => [pull.number, candidateOf(pull, scope)]));
    changes = original.branches.filter((branch) => current.get(branch.number)?.sha !== branch.sha).map(({ number }) => number);
  }
  if (input.action === "merge_back") {
    if (original.kind !== "hotfix" || !original.mergeBackBranch) throw fail("INVALID_TRANSITION");
    const [pull] = await readReleaseGitHub(app, repo.id, (github, installation, fullName) => github.getReleasePulls(installation, fullName, [input.number]));
    if (!pull || pull.isCrossRepository || pull.state !== "MERGED" || pull.baseRefName !== original.mergeBackBranch || !sha.safeParse(pull.headRefOid).success) {
      throw invalid("number", "NOT_ALLOWED");
    }
    mergeBackSha = pull.headRefOid;
  }
  return app.db.transaction(async (tx) => {
    const locked = await writeContext(tx, actor, projectId, repositoryId, "plan", true);
    // Lock the plan as well as the project. The PR webhook can update plans across projects independently.
    const [plan] = await tx.select().from(repositoryReleasePlans).where(and(inRepository(locked.link), eq(repositoryReleasePlans.id, original.id))).for("update");
    if (!plan || plan.version !== input.expectedVersion || link.id !== locked.link.id || link.version !== locked.link.version) throw fail("VERSION_CONFLICT");
    const now = app.now();
    let patch: Partial<Pick<PlanRow, "qa" | "mergeBack">> = {};
    let detail: Record<string, unknown> | null = null;
    if (input.action === "qa" || (input.action === "check" && changes.length && plan.qa?.status === "passed")) {
      const qa: ReleaseQa = {
        status: changes.length ? "stale" : input.action === "qa" ? input.status : "stale",
        at: now.toISOString(), note: input.action === "qa" ? input.note : plan.qa!.note, changes,
      };
      patch = { qa };
      detail = { qa };
    } else if (input.action === "merge_back" && mergeBackSha) {
      patch = { mergeBack: { number: input.number, sha: mergeBackSha, note: input.note, at: now.toISOString() } };
      detail = patch;
    } else if (input.action === "deployment") {
      const record = await linkReleaseDeployment(tx, plan, input.deploymentId, input.evidence ?? null, now);
      if (record) detail = { deploymentId: record.id, result: record.result, evidence: input.evidence };
    }
    let saved = plan;
    if (detail) {
      [saved] = await tx.update(repositoryReleasePlans).set({ ...patch, version: plan.version + 1, updatedAt: now })
        .where(eq(repositoryReleasePlans.id, plan.id)).returning();
      await audit(tx, { actor, requestId }, {
        action: `project.repository_release_${input.action}`,
        targetType: "project_repository", targetId: repo.publicId,
        after: { projectId, releaseId, scopeVersion: plan.scopeVersion, ...detail },
      });
    }
    return { plan: view(saved, (await attemptsByPlan(tx, [saved.id])).get(saved.id)), changes };
  });
}

export async function projectReleaseGroups(app: App, actor: Actor, projectId: string, after: string | null) {
  const project = await findProject(app.db, actor, projectId);
  if (after && !safeText(100).safeParse(after).success) throw fail("INVALID_REQUEST");
  const pageSize = 20;
  const groups = await app.db.selectDistinct({ name: repositoryReleasePlans.groupName }).from(repositoryReleasePlans)
    .where(and(eq(repositoryReleasePlans.projectId, project.id), isNotNull(repositoryReleasePlans.groupName),
      after ? sql`${repositoryReleasePlans.groupName} > ${after}` : undefined))
    .orderBy(repositoryReleasePlans.groupName).limit(pageSize + 1);
  const output = new Map(groups.slice(0, pageSize).map(({ name }) => [name!, new Map<string, ReleaseGroup["repositories"][number]>()]));
  if (!output.size) return { items: [], nextCursor: null };
  const rows = await app.db.select({ plan: repositoryReleasePlans, repositoryId: githubRepositories.publicId, repositoryName: githubRepositories.fullName })
    .from(repositoryReleasePlans)
    .innerJoin(githubRepositories, eq(githubRepositories.id, repositoryReleasePlans.repositoryId))
    .where(and(eq(repositoryReleasePlans.projectId, project.id), inArray(repositoryReleasePlans.groupName, [...output.keys()])))
    .orderBy(githubRepositories.fullName);
  const attempts = await attemptsByPlan(app.db, rows.map(({ plan }) => plan.id));
  for (const { plan, repositoryId, repositoryName } of rows) {
    const entries = output.get(plan.groupName!)!;
    const repo = entries.get(repositoryId) ?? { repositoryId, repositoryName, stage: null, prod: null };
    repo[plan.environment] = { name: plan.name, status: releaseStatus(attempts.get(plan.id) ?? [], plan.scopeVersion) };
    entries.set(repositoryId, repo);
  }
  const items = [...output].map(([name, repositories]) => ({ name, repositories: [...repositories.values()] }));
  return { items, nextCursor: groups.length > pageSize ? items.at(-1)!.name : null };
}
