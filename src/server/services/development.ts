import { and, desc, eq, sql } from "drizzle-orm";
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

/** 티켓 상세의 개발 정보(API 명세 14.5). */
export async function developmentOf(app: App, actor: Actor, ticket: typeof tickets.$inferSelect) {
  const rows = await app.db.select().from(githubTransfers).where(eq(githubTransfers.ticketId, ticket.id)).orderBy(desc(githubTransfers.createdAt), desc(githubTransfers.id));
  const current = rows.find((r) => (ACTIVE as readonly string[]).includes(r.status)) ?? rows[0] ?? null;
  const path = resolutionPathOf(rows);
  let canTransfer = false;
  if (app.github && !rows.some((r) => (ACTIVE as readonly string[]).includes(r.status)) && ticket.projectId && ticket.status !== "closed" && ticket.status !== "resolved") {
    const [project] = await app.db.select().from(projects).where(eq(projects.id, ticket.projectId));
    canTransfer = !!(await usableRepo(app.db, project.repositoryId)) && (await canWriteProject(app.db, actor, ticket.projectId));
  }
  const changeSet = path === "code_change" ? await readinessOf(app.db, ticket) : null;
  return {
    development: {
      transfer: current ? await transferView(app, actor, current) : null,
      history: rows.filter((r) => r !== current).map((r) => ({ id: r.publicId, status: r.status, issueNumber: r.issueNumber, createdAt: iso(r.createdAt) })),
      resolutionPath: path,
      changeSet: changeSet ? { version: ticket.changeSetVersion, items: changeSet.items, ready: { qa: changeSet.qa, deploy: changeSet.deploy } } : null,
    },
    canTransfer,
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

/** 변경 집합: 연결된 이관의 병합 PR(제외 포함, 표시용)과 참조. */
export async function changeSetOf(db: Db, ticketId: number) {
  const pulls = await db
    .select({ pull: pullRequestLinks, excludedByName: users.name })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .leftJoin(users, eq(users.id, pullRequestLinks.excludedBy))
    .where(and(eq(githubTransfers.ticketId, ticketId), eq(githubTransfers.status, "linked"), eq(pullRequestLinks.state, "merged")))
    .orderBy(pullRequestLinks.prNumber);
  const refs = await db
    .select({ ref: changeSetRefs, addedByName: users.name })
    .from(changeSetRefs)
    .innerJoin(users, eq(users.id, changeSetRefs.addedBy))
    .where(eq(changeSetRefs.ticketId, ticketId))
    .orderBy(changeSetRefs.createdAt, changeSetRefs.id);
  const included = pulls.filter((p) => !p.pull.excludedAt);
  const snapshot: ChangeSetSnapshot = {
    pullRequests: included.map((p) => ({ number: p.pull.prNumber, mergeCommitSha: p.pull.mergeCommitSha })),
    refs: refs.map((r) => ({ kind: r.ref.kind, reference: r.ref.reference })),
  };
  return { pulls, refs, snapshot, items: included.length + refs.length };
}

export async function latestQaOf(db: Db, ticketId: number) {
  const [row] = await db.select().from(qaResults).where(eq(qaResults.ticketId, ticketId)).orderBy(desc(qaResults.recordedAt), desc(qaResults.id)).limit(1);
  return row ?? null;
}

export async function latestVerificationOf(db: Db, qaResultId: number) {
  const [row] = await db
    .select()
    .from(deployVerifications)
    .where(eq(deployVerifications.qaResultId, qaResultId))
    .orderBy(desc(deployVerifications.createdAt), desc(deployVerifications.id))
    .limit(1);
  return row ?? null;
}

/** 코드 변경 티켓의 해결 조건: 지금 버전의 최신 QA 통과, 그 QA를 가리키는 마지막 운영 반영 확인이 성공. */
export async function readinessOf(db: Db, ticket: Pick<Ticket, "id" | "changeSetVersion">) {
  const { items } = await changeSetOf(db, ticket.id);
  const qa = await latestQaOf(db, ticket.id);
  const qaReady = !!qa && qa.result === "passed" && qa.changeSetVersion === ticket.changeSetVersion;
  const verification = qa ? await latestVerificationOf(db, qa.id) : null;
  // 근거 배포가 롤백되면 그 확인은 "반영 취소됨"이다(코드·상태 정의서 15.4).
  const [record] = verification?.deploymentRecordId
    ? await db.select({ rolledBackAt: deploymentRecords.rolledBackAt }).from(deploymentRecords).where(eq(deploymentRecords.id, verification.deploymentRecordId))
    : [];
  const rolledBack = !!record?.rolledBackAt;
  return { items, latestQa: qa, verification, rolledBack, qa: qaReady, deploy: qaReady && verification?.result === "success" && !rolledBack };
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

/** 주기 단계 계산용: 주기 안 코드 변경 티켓과 각 조건. */
export async function codeTicketsOf(db: Db, cycleId: number) {
  const rows = await db
    .selectDistinct({ id: tickets.id, changeSetVersion: tickets.changeSetVersion })
    .from(tickets)
    .innerJoin(githubTransfers, and(eq(githubTransfers.ticketId, tickets.id), eq(githubTransfers.status, "linked")))
    .where(eq(tickets.cycleId, cycleId));
  const states = [];
  for (const row of rows) states.push(await readinessOf(db, row));
  return { total: rows.length, qaPassed: states.filter((s) => s.qa).length, deployed: states.filter((s) => s.deploy).length };
}

