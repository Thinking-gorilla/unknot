import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import {
  checkRuns,
  deploymentRecords,
  githubRepositories,
  githubTransfers,
  projectMembers,
  projectRepositories,
  projectRepositoryOwners,
  projects,
  pullRequestLinks,
  taskIssueLinks,
  tasks,
  tickets,
  users,
} from "../db/schema";
import { fail, invalid } from "../http/errors";
import { optionalText, text, uuid } from "../http/input";
import { GITHUB_ISSUE_IMPORT_QUEUE } from "../integrations/queue";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { recordView } from "./deployments";
import { PENDING, readinessOf, transferView, usableRepo, type Repo, type RepoLink } from "./development";
import { notify } from "./notify";
import { afterCursor, cursorTime, iso, pageOf } from "./paging";
import { branchMapOf, releaseBranchColumns, releaseBranchesInput, verifyReleaseBranches } from "./release-branches";
import { ticketScope } from "./scope";
import { linkView as taskIssueView } from "./task-issues";

/** 프로젝트 다중 저장소와 저장소 담당자(API 명세 23장, 코드·상태 정의서 19장). */

export const MAX_LINKS = 20;
export const MAX_OWNERS = 10;
const NO_ID = "00000000-0000-0000-0000-000000000000";
const PENDING_TASK_ISSUE = ["queued", "in_progress", "needs_review"] as const;
const FAILED = ["failure", "timed_out"];

const label = z.string().trim().min(1).max(30);
const owners = z.array(uuid).max(MAX_OWNERS);
export const connectInput = z.strictObject({
  repositoryId: uuid, label: label.optional(), ownerIds: owners.optional(), isDefault: z.boolean().optional(), releaseBranches: releaseBranchesInput.optional(), routingNotes: optionalText(1000),
});
export const linkPatch = z.strictObject({ expectedVersion: z.number().int().min(1), label: label.optional(), ownerIds: owners.optional(), isDefault: z.literal(true).optional(), routingNotes: optionalText(1000) });
export const importInput = z.strictObject({ mode: z.enum(["off", "label", "milestone"]), value: text(100).nullable().optional() });
export const removeInput = z.strictObject({ reason: optionalText(500) });

type Project = typeof projects.$inferSelect;
type Row = { link: RepoLink; repo: Repo };

export async function findProject(db: Db, actor: Actor, publicId: string, lock = false) {
  // 고객 쪽에는 프로젝트가 있다는 것도 알리지 않는다(API 명세 13.7).
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
  const q = db
    .select()
    .from(projects)
    .where(and(eq(projects.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(projects.organizationId, actor.organizationId)));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function isProjectOwner(db: Db, actor: Actor, projectId: number) {
  if (actor.role === "admin") return true;
  if (actor.role !== "agent") return false;
  const [row] = await db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, actor.userId), eq(projectMembers.role, "owner")));
  return !!row;
}

export async function isRepoOwner(db: Db, actor: Actor, linkId: number) {
  const [row] = await db
    .select()
    .from(projectRepositoryOwners)
    .where(and(eq(projectRepositoryOwners.projectRepositoryId, linkId), eq(projectRepositoryOwners.userId, actor.userId)));
  return !!row;
}

/** 경로의 저장소 연결: 빠지지 않은 연결, 없으면 가장 최근에 뺀 연결(읽기 전용). */
export async function findLink(db: Db, project: Project, repositoryPublicId: string, opts: { lock?: boolean; activeOnly?: boolean } = {}) {
  const q = db
    .select({ link: projectRepositories, repo: githubRepositories })
    .from(projectRepositories)
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .where(
      and(
        eq(projectRepositories.projectId, project.id),
        eq(githubRepositories.publicId, uuid.safeParse(repositoryPublicId).data ?? NO_ID),
        opts.activeOnly ? isNull(projectRepositories.removedAt) : undefined,
      ),
    )
    .orderBy(sql`${projectRepositories.removedAt} desc nulls first`, desc(projectRepositories.id))
    .limit(1);
  const [row] = opts.lock ? await q.for("update", { of: projectRepositories }) : await q;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

async function ownersOf(db: Db, linkIds: number[]) {
  if (!linkIds.length) return [];
  return db
    .select({ linkId: projectRepositoryOwners.projectRepositoryId, userId: users.id, id: users.publicId, name: users.name })
    .from(projectRepositoryOwners)
    .innerJoin(users, eq(users.id, projectRepositoryOwners.userId))
    .where(inArray(projectRepositoryOwners.projectRepositoryId, linkIds))
    .orderBy(asc(users.name));
}

/** 저장소 담당자 자격: 그 프로젝트 구성원이고 활성인 관리자·담당자(19.2). */
async function eligibleOwners(tx: Db, project: Project, ownerPublicIds: string[]) {
  if (new Set(ownerPublicIds).size !== ownerPublicIds.length) throw invalid("ownerIds", "DUPLICATE");
  if (!ownerPublicIds.length) return [];
  const rows = await tx
    .select({ id: users.id, publicId: users.publicId })
    .from(users)
    .innerJoin(projectMembers, and(eq(projectMembers.userId, users.id), eq(projectMembers.projectId, project.id)))
    .where(and(inArray(users.publicId, ownerPublicIds), eq(users.organizationId, project.organizationId), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])));
  if (rows.length !== ownerPublicIds.length) throw invalid("ownerIds", "NOT_ALLOWED");
  return rows;
}

// ── 응답 ────────────────────────────────────────────────────────

async function counts(db: Db, actor: Actor, projectId: number, repositoryId: number) {
  const scope = await ticketScope(db, actor);
  const [transferCounts] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${githubTransfers.status} in ('queued', 'in_progress', 'needs_review'))::int`,
      linked: sql<number>`count(*) filter (where ${githubTransfers.status} = 'linked')::int`,
    })
    .from(githubTransfers)
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .where(and(eq(githubTransfers.repositoryId, repositoryId), eq(tickets.projectId, projectId), scope));
  const [issues] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(taskIssueLinks)
    .innerJoin(tasks, eq(tasks.id, taskIssueLinks.taskId))
    .where(and(eq(taskIssueLinks.repositoryId, repositoryId), eq(tasks.projectId, projectId), eq(taskIssueLinks.status, "linked"), eq(taskIssueLinks.issueState, "open")));
  // 이 프로젝트 티켓의 열린 PR마다 검사 이름별 최신 결과를 보고, 실패한 것을 센다.
  const pulls = await db
    .selectDistinct({ prNumber: pullRequestLinks.prNumber })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .where(and(eq(githubTransfers.repositoryId, repositoryId), eq(tickets.projectId, projectId), eq(pullRequestLinks.state, "open"), scope));
  let checkFailures = 0;
  if (pulls.length) {
    const runs = await db.select().from(checkRuns).where(eq(checkRuns.repositoryId, repositoryId)).orderBy(desc(checkRuns.eventAt), desc(checkRuns.id));
    for (const { prNumber } of pulls) {
      const seen = new Set<string>();
      for (const run of runs) {
        if (!run.prNumbers.includes(prNumber) || seen.has(run.name)) continue;
        seen.add(run.name);
        if (run.conclusion && FAILED.includes(run.conclusion)) checkFailures++;
      }
    }
  }
  return { pendingTransfers: transferCounts.pending, linkedTransfers: transferCounts.linked, openTaskIssues: issues.n, checkFailures };
}

async function lastProduction(db: Db, repositoryId: number) {
  const [row] = await db
    .select()
    .from(deploymentRecords)
    .where(and(eq(deploymentRecords.repositoryId, repositoryId), eq(deploymentRecords.isProduction, true), inArray(deploymentRecords.kind, ["deployment", "rollback"])))
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id))
    .limit(1);
  return row ? recordView(row) : null;
}

async function viewOf(app: App, actor: Actor, project: Project, row: Row, owners: { id: string; name: string; userId: number }[]) {
  const manager = await isProjectOwner(app.db, actor, project.id);
  const removed = !!row.link.removedAt;
  const ownsRepository = owners.some((o) => o.userId === actor.userId);
  const can: string[] = [];
  if (!removed && manager) can.push("edit", "remove");
  if (!removed && (manager || ownsRepository)) can.push("import");
  return {
    repository: { id: row.repo.publicId, fullName: row.repo.fullName, isPrivate: row.repo.isPrivate },
    label: row.link.label,
    routingNotes: row.link.routingNotes,
    isDefault: row.link.isDefault,
    owners: owners.map((o) => ({ id: o.id, name: o.name })),
    usable: !!(await usableRepo(app.db, row.repo.id)),
    issueImport: { mode: row.link.issueImportMode, value: row.link.issueImportValue },
    releaseBranches: branchMapOf(row.link),
    canPlanRelease: !removed && (manager || ownsRepository),
    counts: await counts(app.db, actor, project.id, row.repo.id),
    lastProduction: await lastProduction(app.db, row.repo.id),
    version: row.link.version,
    removedAt: iso(row.link.removedAt),
    can,
  };
}

/** 프로젝트의 저장소 연결 목록. 기본 먼저, 그다음 이름표 순. */
export async function linkViews(app: App, actor: Actor, project: Project, includeRemoved = false) {
  const rows = await app.db
    .select({ link: projectRepositories, repo: githubRepositories })
    .from(projectRepositories)
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .where(and(eq(projectRepositories.projectId, project.id), includeRemoved ? undefined : isNull(projectRepositories.removedAt)))
    .orderBy(sql`${projectRepositories.removedAt} is not null`, desc(projectRepositories.isDefault), asc(sql`lower(${projectRepositories.label})`), desc(projectRepositories.id));
  const allOwners = await ownersOf(app.db, rows.map((r) => r.link.id));
  const items = [];
  for (const row of rows) items.push(await viewOf(app, actor, project, row, allOwners.filter((o) => o.linkId === row.link.id)));
  return items;
}

export async function listLinks(app: App, actor: Actor, projectPublicId: string, includeRemoved: boolean) {
  const project = await findProject(app.db, actor, projectPublicId);
  return { items: await linkViews(app, actor, project, includeRemoved) };
}

export async function getLink(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string) {
  const project = await findProject(app.db, actor, projectPublicId);
  const row = await findLink(app.db, project, repositoryPublicId);
  return viewOf(app, actor, project, row, await ownersOf(app.db, [row.link.id]));
}

// ── 연결·바꾸기·빼기 ────────────────────────────────────────────

async function assertLabelFree(tx: Db, projectId: number, value: string, exceptLinkId?: number) {
  const [same] = await tx
    .select({ id: projectRepositories.id })
    .from(projectRepositories)
    .where(
      and(
        eq(projectRepositories.projectId, projectId),
        isNull(projectRepositories.removedAt),
        sql`lower(${projectRepositories.label}) = lower(${value})`,
        exceptLinkId ? ne(projectRepositories.id, exceptLinkId) : undefined,
      ),
    );
  if (same) throw invalid("label", "DUPLICATE");
}

/** 새로 지정된 담당자에게 알린다(자기 자신 제외는 notify 가 한다). */
async function notifyAssigned(app: App, tx: Db, actor: Actor, project: Project, row: Row, userIds: number[]) {
  if (!userIds.length) return;
  await notify(app, tx, {
    kind: "repository_assigned",
    organizationId: project.organizationId,
    userIds,
    actorUserId: actor.userId,
    detail: { projectId: project.publicId, projectName: project.name, repositoryId: row.repo.publicId, label: row.link.label, fullName: row.repo.fullName },
  });
}

async function unsetDefault(tx: Tx, projectId: number, exceptLinkId: number) {
  await tx
    .update(projectRepositories)
    .set({ isDefault: false, version: sql`${projectRepositories.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(projectRepositories.projectId, projectId), eq(projectRepositories.isDefault, true), isNull(projectRepositories.removedAt), ne(projectRepositories.id, exceptLinkId)));
}

export async function connect(app: App, actor: Actor, projectPublicId: string, input: z.infer<typeof connectInput>, requestId: string) {
  if (input.releaseBranches) {
    const project = await findProject(app.db, actor, projectPublicId);
    if (!(await isProjectOwner(app.db, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const [repo] = await app.db.select().from(githubRepositories).where(and(eq(githubRepositories.publicId, input.repositoryId), eq(githubRepositories.organizationId, actor.organizationId)));
    if (!repo || !(await usableRepo(app.db, repo.id))) throw invalid("repositoryId", "NOT_ALLOWED");
    await verifyReleaseBranches(app, repo.id, input.releaseBranches);
  }
  const result = await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectPublicId, true);
    if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const [repo] = await tx.select().from(githubRepositories).where(and(eq(githubRepositories.publicId, input.repositoryId), eq(githubRepositories.organizationId, actor.organizationId)));
    if (!repo || !(await usableRepo(tx, repo.id))) throw invalid("repositoryId", "NOT_ALLOWED");
    const active = await tx.select().from(projectRepositories).where(and(eq(projectRepositories.projectId, project.id), isNull(projectRepositories.removedAt)));
    if (active.some((l) => l.repositoryId === repo.id)) throw invalid("repositoryId", "DUPLICATE");
    if (active.length >= MAX_LINKS) throw invalid("repositoryId", "NOT_ALLOWED");
    const name = input.label ?? repo.fullName.split("/").pop()!.slice(0, 30);
    await assertLabelFree(tx, project.id, name);
    const ownerRows = await eligibleOwners(tx, project, input.ownerIds ?? []);
    // 첫 연결은 자동으로 기본 저장소다(19.1).
    const isDefault = active.length === 0 || input.isDefault === true;
    const [link] = await tx
      .insert(projectRepositories)
      .values({
        organizationId: project.organizationId, projectId: project.id, repositoryId: repo.id, label: name, isDefault: false, createdBy: actor.userId, routingNotes: input.routingNotes ?? null,
        ...(input.releaseBranches ? releaseBranchColumns(input.releaseBranches) : {}),
      })
      .returning();
    if (isDefault) {
      await unsetDefault(tx, project.id, link.id);
      await tx.update(projectRepositories).set({ isDefault: true }).where(eq(projectRepositories.id, link.id));
    }
    if (ownerRows.length) {
      await tx.insert(projectRepositoryOwners).values(ownerRows.map((o) => ({ organizationId: project.organizationId, projectRepositoryId: link.id, userId: o.id, addedBy: actor.userId })));
    }
    await notifyAssigned(app, tx, actor, project, { link, repo }, ownerRows.map((o) => o.id));
    await audit(tx, { actor, requestId }, {
      action: "project.repository_added",
      targetType: "project_repository",
      targetId: repo.publicId,
      after: { project: project.publicId, repository: repo.fullName, label: name, isDefault, owners: input.ownerIds ?? [], releaseBranches: input.releaseBranches ?? null, routingNotes: input.routingNotes ?? null },
    });
    return { project, repo };
  });
  return getLink(app, actor, result.project.publicId, result.repo.publicId);
}

export async function updateLink(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string, input: z.infer<typeof linkPatch>, requestId: string) {
  await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectPublicId, true);
    if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const row = await findLink(tx, project, repositoryPublicId, { lock: true, activeOnly: true });
    if (row.link.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    const before = { label: row.link.label, isDefault: row.link.isDefault, owners: (await ownersOf(tx, [row.link.id])).map((o) => o.id), routingNotes: row.link.routingNotes };
    const routingNotes = input.routingNotes === undefined ? row.link.routingNotes : input.routingNotes;
    if (input.label !== undefined && input.label !== row.link.label) await assertLabelFree(tx, project.id, input.label, row.link.id);
    if (input.isDefault && !row.link.isDefault) await unsetDefault(tx, project.id, row.link.id);
    await tx
      .update(projectRepositories)
      .set({ label: input.label ?? row.link.label, routingNotes, isDefault: input.isDefault ? true : row.link.isDefault, version: row.link.version + 1, updatedAt: app.now() })
      .where(eq(projectRepositories.id, row.link.id));
    let owners = before.owners;
    if (input.ownerIds) {
      const next = await eligibleOwners(tx, project, input.ownerIds);
      const current = await ownersOf(tx, [row.link.id]);
      const added = next.filter((n) => !current.some((c) => c.userId === n.id));
      const gone = current.filter((c) => !next.some((n) => n.id === c.userId));
      if (gone.length) {
        await tx
          .delete(projectRepositoryOwners)
          .where(and(eq(projectRepositoryOwners.projectRepositoryId, row.link.id), inArray(projectRepositoryOwners.userId, gone.map((g) => g.userId))));
      }
      if (added.length) {
        await tx.insert(projectRepositoryOwners).values(added.map((o) => ({ organizationId: project.organizationId, projectRepositoryId: row.link.id, userId: o.id, addedBy: actor.userId })));
      }
      await notifyAssigned(app, tx, actor, project, { ...row, link: { ...row.link, label: input.label ?? row.link.label } }, added.map((o) => o.id));
      owners = input.ownerIds;
    }
    await audit(tx, { actor, requestId }, {
      action: "project.repository_updated",
      targetType: "project_repository",
      targetId: row.repo.publicId,
      before,
      after: { label: input.label ?? row.link.label, isDefault: input.isDefault ? true : row.link.isDefault, owners, routingNotes },
    });
  });
  return getLink(app, actor, projectPublicId, repositoryPublicId);
}

export async function setLinkImport(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string, input: z.infer<typeof importInput>, requestId: string) {
  const value = input.mode === "off" ? null : (input.value ?? null);
  if (input.mode !== "off" && !value) throw invalid("value", "REQUIRED");
  await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectPublicId, true);
    const row = await findLink(tx, project, repositoryPublicId, { lock: true, activeOnly: true });
    // 관리자, 프로젝트 담당자, 그 저장소의 담당자(19.1). 구성원 자격도 지금 있어야 한다.
    if (!(await isProjectOwner(tx, actor, project.id)) && !(await isRepoOwner(tx, actor, row.link.id))) throw fail("ACTION_NOT_ALLOWED");
    if (input.mode !== "off") {
      if (!app.github || !(await usableRepo(tx, row.repo.id))) throw invalid("mode", "NOT_ALLOWED");
      // 같은 저장소를 쓰는 다른 프로젝트와 범위가 같으면 같은 이슈를 두고 다툰다(FSD §9).
      const [overlap] = await tx
        .select({ id: projectRepositories.id })
        .from(projectRepositories)
        .where(
          and(
            eq(projectRepositories.repositoryId, row.repo.id),
            ne(projectRepositories.projectId, project.id),
            isNull(projectRepositories.removedAt),
            eq(projectRepositories.issueImportMode, input.mode),
            eq(projectRepositories.issueImportValue, value!),
          ),
        );
      if (overlap) throw invalid("value", "DUPLICATE");
    }
    await tx
      .update(projectRepositories)
      .set({ issueImportMode: input.mode, issueImportValue: value, version: row.link.version + 1, updatedAt: app.now() })
      .where(eq(projectRepositories.id, row.link.id));
    if (input.mode !== "off") await app.queue.send(tx, GITHUB_ISSUE_IMPORT_QUEUE, { projectId: project.publicId, repositoryId: row.repo.publicId });
    await audit(tx, { actor, requestId }, {
      action: "project_repository.issue_import_set",
      targetType: "project_repository",
      targetId: row.repo.publicId,
      before: { mode: row.link.issueImportMode, value: row.link.issueImportValue },
      after: { project: project.publicId, mode: input.mode, value },
    });
  });
  return getLink(app, actor, projectPublicId, repositoryPublicId);
}

export async function removeLink(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string, reason: string | null, requestId: string) {
  await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectPublicId, true);
    if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const row = await findLink(tx, project, repositoryPublicId, { lock: true, activeOnly: true });
    const [transfers] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(githubTransfers)
      .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
      .where(and(eq(githubTransfers.repositoryId, row.repo.id), eq(tickets.projectId, project.id), inArray(githubTransfers.status, [...PENDING])));
    const [taskIssues] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(taskIssueLinks)
      .innerJoin(tasks, eq(tasks.id, taskIssueLinks.taskId))
      .where(and(eq(taskIssueLinks.repositoryId, row.repo.id), eq(tasks.projectId, project.id), inArray(taskIssueLinks.status, [...PENDING_TASK_ISSUE])));
    if (transfers.n || taskIssues.n) throw fail("REPOSITORY_BUSY", { blocking: { transfers: transfers.n, taskIssues: taskIssues.n } });
    if (row.link.isDefault) {
      const [other] = await tx
        .select({ id: projectRepositories.id })
        .from(projectRepositories)
        .where(and(eq(projectRepositories.projectId, project.id), isNull(projectRepositories.removedAt), ne(projectRepositories.id, row.link.id)));
      // 다른 연결이 있으면 기본을 먼저 옮겨야 한다. 마지막 하나면 그냥 뺀다(19.1).
      if (other) throw invalid("isDefault", "NOT_ALLOWED");
    }
    const owners = await ownersOf(tx, [row.link.id]);
    await tx.delete(projectRepositoryOwners).where(eq(projectRepositoryOwners.projectRepositoryId, row.link.id));
    await tx
      .update(projectRepositories)
      .set({ isDefault: false, issueImportMode: "off", issueImportValue: null, removedAt: app.now(), removedBy: actor.userId, version: row.link.version + 1, updatedAt: app.now() })
      .where(eq(projectRepositories.id, row.link.id));
    await audit(tx, { actor, requestId }, {
      action: "project.repository_removed",
      targetType: "project_repository",
      targetId: row.repo.publicId,
      reason: reason ?? undefined,
      before: { label: row.link.label, isDefault: row.link.isDefault, owners: owners.map((o) => o.id), issueImport: { mode: row.link.issueImportMode, value: row.link.issueImportValue } },
      after: { project: project.publicId },
    });
  });
  return getLink(app, actor, projectPublicId, repositoryPublicId);
}

/**
 * 구성원에서 빠졌거나 계정이 비활성이 된 사람의 저장소 담당을 지운다(19.2).
 * projectId 를 주면 그 프로젝트만, 아니면 그 사람의 모든 담당을 지운다.
 */
export async function clearOwners(tx: Tx, actor: Actor, requestId: string, userIds: number[], projectId?: number) {
  if (!userIds.length) return;
  const rows = await tx
    .select({ linkId: projectRepositoryOwners.projectRepositoryId, userId: projectRepositoryOwners.userId, userPublicId: users.publicId, repoPublicId: githubRepositories.publicId })
    .from(projectRepositoryOwners)
    .innerJoin(projectRepositories, eq(projectRepositories.id, projectRepositoryOwners.projectRepositoryId))
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .innerJoin(users, eq(users.id, projectRepositoryOwners.userId))
    .where(and(inArray(projectRepositoryOwners.userId, userIds), projectId ? eq(projectRepositories.projectId, projectId) : undefined));
  for (const row of rows) {
    await tx.delete(projectRepositoryOwners).where(and(eq(projectRepositoryOwners.projectRepositoryId, row.linkId), eq(projectRepositoryOwners.userId, row.userId)));
    await audit(tx, { actor, requestId }, { action: "project_repository.owner_cleared", targetType: "project_repository", targetId: row.repoPublicId, before: { owner: row.userPublicId } });
  }
}

// ── 저장소 하나 보기(23.2) ──────────────────────────────────────

export async function linkTransfers(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string, query: { status: string | null; limit: number; cursor: string | null }) {
  const project = await findProject(app.db, actor, projectPublicId);
  const { repo } = await findLink(app.db, project, repositoryPublicId);
  const statuses = query.status ? query.status.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const known = ["queued", "in_progress", "linked", "needs_review", "not_created", "unlinked"];
  if (statuses.some((s) => !known.includes(s))) throw invalid("status", "NOT_ALLOWED");
  const rows = await app.db
    .select({ transfer: githubTransfers, ticket: tickets, cursorTime: cursorTime(githubTransfers.updatedAt), cursorId: githubTransfers.id })
    .from(githubTransfers)
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .where(
      and(
        eq(githubTransfers.repositoryId, repo.id),
        eq(tickets.projectId, project.id),
        await ticketScope(app.db, actor),
        statuses.length ? inArray(githubTransfers.status, statuses as "linked"[]) : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, githubTransfers.updatedAt, githubTransfers.id),
      ),
    )
    .orderBy(desc(githubTransfers.updatedAt), desc(githubTransfers.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  const items = [];
  for (const { transfer, ticket } of page.items) {
    const [assignee] = ticket.assigneeUserId ? await app.db.select({ id: users.publicId, name: users.name }).from(users).where(eq(users.id, ticket.assigneeUserId)) : [];
    const view = await transferView(app, actor, transfer);
    let deploy = null;
    if (transfer.status === "linked") {
      const ready = await readinessOf(app.db, ticket);
      const mine = ready.repositories.find((r) => r.repositoryId === repo.id);
      if (mine) deploy = { verified: mine.deployed, rolledBack: mine.rolledBack };
    }
    items.push({
      ticket: { id: ticket.publicId, number: ticket.number, title: ticket.title, status: ticket.status, assignee: assignee ?? null },
      transfer: { id: view.id, status: view.status, issue: view.issue, pullRequests: view.pullRequests, updatedAt: view.updatedAt },
      deploy,
    });
  }
  return { items, nextCursor: page.nextCursor };
}

export async function linkTaskIssues(app: App, actor: Actor, projectPublicId: string, repositoryPublicId: string, query: { limit: number; cursor: string | null }) {
  const project = await findProject(app.db, actor, projectPublicId);
  const { repo } = await findLink(app.db, project, repositoryPublicId);
  const rows = await app.db
    .select({ link: taskIssueLinks, task: tasks, cursorTime: cursorTime(taskIssueLinks.updatedAt), cursorId: taskIssueLinks.id })
    .from(taskIssueLinks)
    .innerJoin(tasks, eq(tasks.id, taskIssueLinks.taskId))
    .where(
      and(
        eq(taskIssueLinks.repositoryId, repo.id),
        eq(tasks.projectId, project.id),
        ne(taskIssueLinks.status, "not_created"),
        afterCursor(app.env.AUTH_SECRET, query.cursor, taskIssueLinks.updatedAt, taskIssueLinks.id),
      ),
    )
    .orderBy(desc(taskIssueLinks.updatedAt), desc(taskIssueLinks.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  const items = [];
  for (const { link, task } of page.items) {
    const [assignee] = task.assigneeUserId ? await app.db.select({ id: users.publicId, name: users.name }).from(users).where(eq(users.id, task.assigneeUserId)) : [];
    const [cycle] = task.cycleId ? await app.db.execute<{ public_id: string }>(sql`select public_id from cycles where id = ${task.cycleId}`).then((r) => r.rows) : [];
    items.push({
      task: { id: task.publicId, title: task.title, status: task.status, assignee: assignee ?? null, cycleId: cycle?.public_id ?? null },
      issue: await taskIssueView(app.db, link),
    });
  }
  return { items, nextCursor: page.nextCursor };
}
