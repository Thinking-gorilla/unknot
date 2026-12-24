import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import {
  changeSetRefs,
  deploymentRecords,
  deployVerifications,
  githubInstallations,
  githubRepositories,
  githubTransfers,
  projectMembers,
  projectRepositories,
  projectRepositoryOwners,
  projects,
  pullRequestLinks,
  qaResults,
  ticketEvents,
  tickets,
  users,
  type ChangeSetSnapshot,
} from "../db/schema";
import type { Db } from "./accounts";
import { iso } from "./paging";

/**
 * 티켓의 개발 정보(GitHub 이관 상태, 해결 경로). 티켓·프로젝트 서비스가 GitHub 서비스에 기대지 않게 따로 둔다.
 * API 명세 14.5, 코드·상태 정의서 10.3.
 */
type Transfer = typeof githubTransfers.$inferSelect;

/** 이관 확인이 필요한 티켓(코드·상태 정의서 12.3). 목록 거르기와 운영 현황이 함께 쓴다. */
export const TRANSFER_ATTENTION = sql`exists (select 1 from ${githubTransfers} where ${githubTransfers.ticketId} = ${tickets.id} and ${githubTransfers.status} in ('needs_review', 'not_created'))`;

export const NOT_CREATED_WAIT_MS = 10 * 60_000;
/** 진행 중(in_progress)으로 이만큼 머문 이관·작업 이슈는 워커가 멈춘 것으로 보고 확인 필요로 넘긴다(코드·상태 정의서 10.1). */
export const TRANSFER_STALE_MS = 15 * 60_000;
export const ACTIVE = ["queued", "in_progress", "linked", "needs_review"] as const;
export const PENDING = ["queued", "in_progress", "needs_review"] as const;

/** 프로젝트에 쓰기(티켓 연결·이관): 관리자, 또는 프로젝트 구성원인 담당자. */
export async function canWriteProject(db: Db, actor: Actor, projectId: number) {
  if (actor.role === "admin") return true;
  if (actor.role !== "agent") return false;
  const [row] = await db
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, actor.userId)));
  return !!row;
}

/** 지금 이관에 쓸 수 있는 저장소인지: 활성 설치, 접근 가능, 허용. */
export async function usableRepo(db: Db, repositoryId: number | null) {
  if (!repositoryId) return null;
  const [row] = await db
    .select({ repo: githubRepositories, installation: githubInstallations })
    .from(githubRepositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(eq(githubRepositories.id, repositoryId));
  if (!row || !row.repo.accessible || !row.repo.allowed || row.installation.status !== "active") return null;
  return row;
}

export async function projectRepositoryView(db: Db, repositoryId: number | null) {
  if (!repositoryId) return null;
  const [repo] = await db.select().from(githubRepositories).where(eq(githubRepositories.id, repositoryId));
  if (!repo) return null;
  return { id: repo.publicId, fullName: repo.fullName, usable: !!(await usableRepo(db, repositoryId)) };
}

// ── 프로젝트 저장소 연결(코드·상태 정의서 19장) ─────────────────

export type RepoLink = typeof projectRepositories.$inferSelect;
export type Repo = typeof githubRepositories.$inferSelect;

/** 프로젝트의 빠지지 않은 저장소 연결. 기본 먼저, 그다음 이름표 순. */
export async function activeLinks(db: Db, projectId: number) {
  return db
    .select({ link: projectRepositories, repo: githubRepositories })
    .from(projectRepositories)
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .where(and(eq(projectRepositories.projectId, projectId), isNull(projectRepositories.removedAt)))
    .orderBy(desc(projectRepositories.isDefault), asc(sql`lower(${projectRepositories.label})`));
}

export async function defaultLink(db: Db, projectId: number) {
  return (await activeLinks(db, projectId)).find((r) => r.link.isDefault) ?? null;
}

/** 저장소 이름표: 프로젝트의 연결(뺀 것 포함, 최근 것)의 이름표. 연결이 없으면 저장소 이름. */
export async function labelsOf(db: Db, projectId: number | null, repositoryIds: number[]) {
  const ids = [...new Set(repositoryIds)];
  const out = new Map<number, { id: string; label: string; fullName: string; removed: boolean }>();
  if (!ids.length) return out;
  const repos = await db.select().from(githubRepositories).where(inArray(githubRepositories.id, ids));
  const links = projectId
    ? await db
        .select()
        .from(projectRepositories)
        .where(and(eq(projectRepositories.projectId, projectId), inArray(projectRepositories.repositoryId, ids)))
        .orderBy(sql`${projectRepositories.removedAt} desc nulls first`, desc(projectRepositories.id))
    : [];
  for (const repo of repos) {
    const link = links.find((l) => l.repositoryId === repo.id);
    out.set(repo.id, { id: repo.publicId, label: link?.label ?? repo.fullName.split("/").pop()!, fullName: repo.fullName, removed: !link || !!link.removedAt });
  }
  return out;
}

/**
 * 새 이관·작업 이슈의 대상 저장소(코드·상태 정의서 19.3). 입력이 없으면 기본 저장소.
 * 프로젝트의 빠지지 않은 연결이고 지금 쓸 수 있어야 한다.
 */
export async function targetLink(db: Db, projectId: number, repositoryPublicId?: string | null, internalId?: number) {
  const links = await activeLinks(db, projectId);
  const found = internalId
    ? links.find((r) => r.repo.id === internalId)
    : repositoryPublicId
      ? links.find((r) => r.repo.publicId === repositoryPublicId)
      : links.find((r) => r.link.isDefault);
  if (!found) return null;
  const usable = await usableRepo(db, found.repo.id);
  return usable ? { link: found.link, ...usable } : null;
}

/** 저장소 담당자(모든 프로젝트의 빠지지 않은 연결). 사람마다 처음 찾은 연결의 프로젝트·이름표를 쓴다. */
export async function repoOwners(db: Db, repositoryId: number) {
  const rows = await db
    .select({ userId: projectRepositoryOwners.userId, label: projectRepositories.label, project: { id: projects.publicId, name: projects.name } })
    .from(projectRepositoryOwners)
    .innerJoin(projectRepositories, eq(projectRepositories.id, projectRepositoryOwners.projectRepositoryId))
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .where(and(eq(projectRepositories.repositoryId, repositoryId), isNull(projectRepositories.removedAt)))
    .orderBy(asc(projectRepositories.id));
  const seen = new Map<number, (typeof rows)[number]>();
  for (const row of rows) if (!seen.has(row.userId)) seen.set(row.userId, row);
  return [...seen.values()];
}

export async function transferView(app: App, actor: Actor, transfer: Transfer) {
  const db = app.db;
  const [repo] = await db.select().from(githubRepositories).where(eq(githubRepositories.id, transfer.repositoryId));
  const [creator] = await db.select({ name: users.name }).from(users).where(eq(users.id, transfer.createdBy));
  const pulls = await db.select().from(pullRequestLinks).where(eq(pullRequestLinks.transferId, transfer.id)).orderBy(pullRequestLinks.prNumber);
  const mine = transfer.createdBy === actor.userId || actor.role === "admin";
  const can: string[] = [];
  if (transfer.status === "not_created" && mine) can.push("retry");
  if (transfer.status === "needs_review" && mine) can.push("reconcile");
  if (transfer.status === "needs_review" && actor.role === "admin") {
    can.push("manual_link");
    if (transfer.reconcileCandidates === 0 && transfer.reconciledAt && transfer.lastAttemptAt && app.now().getTime() - transfer.lastAttemptAt.getTime() >= NOT_CREATED_WAIT_MS) {
      can.push("confirm_not_created");
    }
  }
  if (transfer.status === "linked" && actor.role === "admin" && !pulls.some((p) => p.state === "merged")) can.push("unlink");
  return {
    id: transfer.publicId,
    status: transfer.status,
    repository: { id: repo.publicId, fullName: repo.fullName },
    title: transfer.title,
    issue: transfer.issueNumber ? { number: transfer.issueNumber, url: transfer.issueUrl, state: transfer.issueState, stateReason: transfer.issueStateReason, syncedAt: iso(transfer.issueSyncedAt) } : null,
    pullRequests: pulls.map((p) => ({ number: p.prNumber, title: p.title, url: p.url, state: p.state, draft: p.draft, mergedAt: iso(p.mergedAt) })),
    errorKind: transfer.errorKind,
    errorMessage: transfer.errorMessage,
    attempts: transfer.attempts,
    reconciledAt: iso(transfer.reconciledAt),
    reconcileCandidates: transfer.reconcileCandidates,
    linkKind: transfer.linkKind,
    decisionReason: transfer.decisionReason,
    can,
    createdBy: { name: creator?.name ?? "" },
    createdAt: iso(transfer.createdAt),
    updatedAt: iso(transfer.updatedAt),
  };
}

const isActive = (status: string) => (ACTIVE as readonly string[]).includes(status);

/** 이관할 수 있는 저장소: 사용 가능한 연결 가운데 이 티켓의 진행 중 이관이 없는 것(코드·상태 정의서 19.3). */
export async function transferTargetsOf(app: App, actor: Actor, ticket: typeof tickets.$inferSelect, rows?: Transfer[]) {
  if (!app.github || !ticket.projectId || ticket.status === "closed" || ticket.status === "resolved") return [];
  if (!(await canWriteProject(app.db, actor, ticket.projectId))) return [];
  const transfers = rows ?? (await app.db.select().from(githubTransfers).where(eq(githubTransfers.ticketId, ticket.id)));
  const busy = new Set(transfers.filter((r) => isActive(r.status)).map((r) => r.repositoryId));
  const out = [];
  for (const { link, repo } of await activeLinks(app.db, ticket.projectId)) {
    if (busy.has(repo.id) || !(await usableRepo(app.db, repo.id))) continue;
    out.push({ id: repo.publicId, label: link.label, fullName: repo.fullName, isDefault: link.isDefault });
  }
  return out;
}

/** 티켓 상세의 개발 정보(API 명세 14.5, 23.3). */
export async function developmentOf(app: App, actor: Actor, ticket: typeof tickets.$inferSelect) {
  const rows = await app.db.select().from(githubTransfers).where(eq(githubTransfers.ticketId, ticket.id)).orderBy(desc(githubTransfers.createdAt), desc(githubTransfers.id));
  const active = rows.filter((r) => isActive(r.status));
  const current = active[0] ?? rows[0] ?? null;
  const path = resolutionPathOf(rows);
  const transferTargets = await transferTargetsOf(app, actor, ticket, rows);
  const changeSet = path === "code_change" ? await readinessOf(app.db, ticket) : null;
  const labels = await labelsOf(app.db, ticket.projectId, rows.map((r) => r.repositoryId));
  const transfers = [];
  for (const row of active) transfers.push({ ...(await transferView(app, actor, row)), label: labels.get(row.repositoryId)?.label ?? null });
  return {
    development: {
      transfer: current ? await transferView(app, actor, current) : null,
      transfers,
      transferTargets,
      history: rows.filter((r) => !isActive(r.status)).map((r) => ({ id: r.publicId, status: r.status, issueNumber: r.issueNumber, repository: labels.get(r.repositoryId)?.fullName ?? null, createdAt: iso(r.createdAt) })),
      resolutionPath: path,
      changeSet: changeSet ? { version: ticket.changeSetVersion, items: changeSet.items, ready: { qa: changeSet.qa, deploy: changeSet.deploy } } : null,
    },
    canTransfer: transferTargets.length > 0,
  };
}

/** 해결 경로(코드·상태 정의서 10.3). */
export function resolutionPathOf(rows: Pick<Transfer, "status">[]): "normal" | "pending" | "code_change" {
  if (rows.some((r) => (PENDING as readonly string[]).includes(r.status))) return "pending";
  if (rows.some((r) => r.status === "linked")) return "code_change";
  return "normal";
}

export async function resolutionPath(db: Db, ticketId: number) {
  return resolutionPathOf(await db.select({ status: githubTransfers.status }).from(githubTransfers).where(eq(githubTransfers.ticketId, ticketId)));
}


// ── 변경 집합과 해결 조건 (코드·상태 정의서 11장) ───────────────

type Ticket = typeof tickets.$inferSelect;

/** 변경 집합: 모든 연결 이관의 병합 PR(제외 포함, 표시용)과 참조. 항목마다 저장소가 있다(코드·상태 정의서 19.4). */
export async function changeSetOf(db: Db, ticketId: number) {
  const pulls = await db
    .select({ pull: pullRequestLinks, repositoryId: githubTransfers.repositoryId, excludedByName: users.name })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .leftJoin(users, eq(users.id, pullRequestLinks.excludedBy))
    .where(and(eq(githubTransfers.ticketId, ticketId), eq(githubTransfers.status, "linked"), eq(pullRequestLinks.state, "merged")))
    .orderBy(githubTransfers.repositoryId, pullRequestLinks.prNumber);
  const refs = await db
    .select({ ref: changeSetRefs, addedByName: users.name })
    .from(changeSetRefs)
    .innerJoin(users, eq(users.id, changeSetRefs.addedBy))
    .where(eq(changeSetRefs.ticketId, ticketId))
    .orderBy(changeSetRefs.createdAt, changeSetRefs.id);
  const included = pulls.filter((p) => !p.pull.excludedAt);
  /** 변경 저장소: 제외되지 않은 병합 PR이나 참조가 있는 저장소. */
  const repositoryIds = [...new Set([...included.map((p) => p.repositoryId), ...refs.map((r) => r.ref.repositoryId)])];
  const repos = repositoryIds.length ? await db.select().from(githubRepositories).where(inArray(githubRepositories.id, repositoryIds)) : [];
  const repoOf = (id: number) => {
    const r = repos.find((x) => x.id === id);
    return r ? { id: r.publicId, fullName: r.fullName } : undefined;
  };
  const snapshot: ChangeSetSnapshot = {
    pullRequests: included.map((p) => ({ number: p.pull.prNumber, mergeCommitSha: p.pull.mergeCommitSha, repository: repoOf(p.repositoryId) })),
    refs: refs.map((r) => ({ kind: r.ref.kind, reference: r.ref.reference, repository: repoOf(r.ref.repositoryId) })),
  };
  return { pulls, refs, snapshot, items: included.length + refs.length, repositoryIds };
}

export async function latestQaOf(db: Db, ticketId: number) {
  const [row] = await db.select().from(qaResults).where(eq(qaResults.ticketId, ticketId)).orderBy(desc(qaResults.recordedAt), desc(qaResults.id)).limit(1);
  return row ?? null;
}

export async function latestVerificationOf(db: Db, qaResultId: number, repositoryId: number) {
  const [row] = await db
    .select()
    .from(deployVerifications)
    .where(and(eq(deployVerifications.qaResultId, qaResultId), eq(deployVerifications.repositoryId, repositoryId)))
    .orderBy(desc(deployVerifications.createdAt), desc(deployVerifications.id))
    .limit(1);
  return row ?? null;
}

/**
 * 코드 변경 티켓의 해결 조건(코드·상태 정의서 19.4): 지금 버전의 최신 QA 통과, 변경 저장소 모두에서
 * 그 QA를 가리키는 마지막 운영 반영 확인이 성공이고 근거 배포가 롤백되지 않았다.
 */
export async function readinessOf(db: Db, ticket: Pick<Ticket, "id" | "changeSetVersion" | "projectId">) {
  const { items, repositoryIds } = await changeSetOf(db, ticket.id);
  const qa = await latestQaOf(db, ticket.id);
  const qaReady = !!qa && qa.result === "passed" && qa.changeSetVersion === ticket.changeSetVersion;
  const labels = await labelsOf(db, ticket.projectId, repositoryIds);
  const repositories = [];
  for (const repositoryId of repositoryIds) {
    const verification = qa ? await latestVerificationOf(db, qa.id, repositoryId) : null;
    // 근거 배포가 롤백되면 그 확인은 "반영 취소됨"이다(코드·상태 정의서 15.4).
    const [record] = verification?.deploymentRecordId
      ? await db.select({ rolledBackAt: deploymentRecords.rolledBackAt }).from(deploymentRecords).where(eq(deploymentRecords.id, verification.deploymentRecordId))
      : [];
    const rolledBack = !!record?.rolledBackAt;
    const meta = labels.get(repositoryId)!;
    repositories.push({ repositoryId, ...meta, verification, rolledBack, deployed: qaReady && verification?.result === "success" && !rolledBack });
  }
  const single = repositories.length === 1 ? repositories[0] : null;
  return {
    items,
    latestQa: qa,
    repositories,
    /** 변경 저장소가 하나일 때만(호환용). */
    verification: single?.verification ?? null,
    rolledBack: single?.rolledBack ?? false,
    missing: repositories.filter((r) => !r.deployed),
    qa: qaReady,
    deploy: qaReady && repositories.length > 0 && repositories.every((r) => r.deployed),
  };
}

/** 변경 집합이 바뀌었다: 버전을 올리고 이력을 남긴다. 그 전 QA는 최신이 아니게 된다. */
export async function bumpChangeSet(tx: Db, ticketId: number, actorUserId: number | null, cause: "merged" | "excluded" | "ref_added" | "reopened", detail: Record<string, unknown> = {}) {
  const [row] = await tx
    .update(tickets)
    .set({ changeSetVersion: sql`${tickets.changeSetVersion} + 1`, version: sql`${tickets.version} + 1`, updatedAt: sql`now()` })
    .where(eq(tickets.id, ticketId))
    .returning({ changeSetVersion: tickets.changeSetVersion });
  await tx.insert(ticketEvents).values({ ticketId, kind: "change_set_changed", isPublic: false, actorUserId, detail: { version: row.changeSetVersion, cause, ...detail } });
  return row.changeSetVersion;
}

/**
 * 여러 티켓의 해결 조건을 한꺼번에 본다. 규칙은 readinessOf 와 같다(코드·상태 정의서 19.4).
 * 목록·주기 단계처럼 티켓마다 따로 물으면 쿼리가 티켓 수만큼 늘어나는 곳에서 쓴다.
 */
export async function readinessFlags(db: Db, rows: Pick<Ticket, "id" | "changeSetVersion">[]) {
  const out = new Map<number, { qa: boolean; deploy: boolean }>();
  const ids = rows.map((row) => row.id);
  if (!ids.length) return out;
  // 변경 저장소: 제외되지 않은 병합 PR이나 참조가 있는 저장소.
  const pulls = await db
    .selectDistinct({ ticketId: githubTransfers.ticketId, repositoryId: githubTransfers.repositoryId })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .where(and(inArray(githubTransfers.ticketId, ids), eq(githubTransfers.status, "linked"), eq(pullRequestLinks.state, "merged"), isNull(pullRequestLinks.excludedAt)));
  const refs = await db
    .selectDistinct({ ticketId: changeSetRefs.ticketId, repositoryId: changeSetRefs.repositoryId })
    .from(changeSetRefs)
    .where(inArray(changeSetRefs.ticketId, ids));
  const qas = await db
    .selectDistinctOn([qaResults.ticketId])
    .from(qaResults)
    .where(inArray(qaResults.ticketId, ids))
    .orderBy(qaResults.ticketId, desc(qaResults.recordedAt), desc(qaResults.id));
  const verifications = qas.length
    ? await db
        .selectDistinctOn([deployVerifications.qaResultId, deployVerifications.repositoryId], {
          qaResultId: deployVerifications.qaResultId,
          repositoryId: deployVerifications.repositoryId,
          result: deployVerifications.result,
          rolledBackAt: deploymentRecords.rolledBackAt,
        })
        .from(deployVerifications)
        .leftJoin(deploymentRecords, eq(deploymentRecords.id, deployVerifications.deploymentRecordId))
        .where(inArray(deployVerifications.qaResultId, qas.map((qa) => qa.id)))
        .orderBy(deployVerifications.qaResultId, deployVerifications.repositoryId, desc(deployVerifications.createdAt), desc(deployVerifications.id))
    : [];
  for (const row of rows) {
    const repositoryIds = [...new Set([...pulls, ...refs].filter((r) => r.ticketId === row.id).map((r) => r.repositoryId))];
    const qa = qas.find((q) => q.ticketId === row.id);
    const qaReady = !!qa && qa.result === "passed" && qa.changeSetVersion === row.changeSetVersion;
    const deployed = (repositoryId: number) => {
      const v = qa ? verifications.find((x) => x.qaResultId === qa.id && x.repositoryId === repositoryId) : undefined;
      // 근거 배포가 롤백되면 그 확인은 "반영 취소됨"이다(코드·상태 정의서 15.4).
      return qaReady && v?.result === "success" && !v.rolledBackAt;
    };
    out.set(row.id, { qa: qaReady, deploy: qaReady && repositoryIds.length > 0 && repositoryIds.every(deployed) });
  }
  return out;
}

/** 주기 단계 계산용: 주기마다 코드 변경 티켓 수와 QA·운영 반영을 채운 수. 주기 수와 상관없이 쿼리 수가 일정하다. */
export async function codeTicketsOfCycles(db: Db, cycleIds: number[]) {
  const out = new Map<number, { total: number; qaPassed: number; deployed: number }>(cycleIds.map((id) => [id, { total: 0, qaPassed: 0, deployed: 0 }]));
  if (!cycleIds.length) return out;
  const rows = await db
    .selectDistinct({ id: tickets.id, changeSetVersion: tickets.changeSetVersion, cycleId: tickets.cycleId })
    .from(tickets)
    .innerJoin(githubTransfers, and(eq(githubTransfers.ticketId, tickets.id), eq(githubTransfers.status, "linked")))
    .where(inArray(tickets.cycleId, cycleIds));
  const flags = await readinessFlags(db, rows);
  for (const row of rows) {
    const count = out.get(row.cycleId!)!;
    const state = flags.get(row.id)!;
    count.total++;
    if (state.qa) count.qaPassed++;
    if (state.deploy) count.deployed++;
  }
  return out;
}

/** 주기 단계 계산용: 주기 안 코드 변경 티켓과 각 조건. */
export async function codeTicketsOf(db: Db, cycleId: number) {
  return (await codeTicketsOfCycles(db, [cycleId])).get(cycleId)!;
}

