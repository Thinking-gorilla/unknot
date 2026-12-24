import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import {
  githubInstallations,
  githubRepositories,
  githubSetupStates,
  githubTransfers,
  pullRequestLinks,
  ticketEvents,
  tickets,
  transferPreviews,
  webhookDeliveries,
  type TicketEventKind,
} from "../db/schema";
import { GitHubError, type GitHubIssue, type GitHubRepo } from "../integrations/github";
import { GITHUB_TRANSFER_QUEUE, GITHUB_WEBHOOK_QUEUE } from "../integrations/queue";
import { fail, invalid } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import { sha256 } from "../security/keys";
import type { Db, Tx } from "./accounts";
import { assertApproved } from "./approvals";
import { assertNotDuplicate } from "./relations";
import { audit } from "./audit";
import { notify } from "./notify";
import { createIssueOnce, markedIssues, moveStale, repoContext, STALE_MESSAGE, staleCondition } from "./issue-creation";
import { iso } from "./paging";
import { ACTIVE, bumpChangeSet, canWriteProject, NOT_CREATED_WAIT_MS, projectRepositoryView, repoOwners, targetLink, transferView } from "./development";
import { findVisible, ticketNumber } from "./tickets";
import { DEPLOY_EVENTS, deploymentSubject, enqueueProjectItem, handleDeploymentEvent } from "./deployments";
import { resyncRepository, syncIssueEvent } from "./task-issues";
import { invalidateReleaseQa, releasePullRevision } from "./release-plan-webhook";
import { currentRoutingAnalysis, routingAnalysis } from "./ticket-analysis";
import { triageEnabled } from "./triage-run";

type Transfer = typeof githubTransfers.$inferSelect;

const STATE_TTL_MS = 10 * 60_000;
const PREVIEW_TTL_MS = 30 * 60_000;
const NO_ID = "00000000-0000-0000-0000-000000000000";

export const reposInput = z.strictObject({ settingsVersion: z.number().int().min(1), repositoryIds: z.array(uuid).max(500) });
export const previewInput = z.strictObject({
  expectedVersion: z.number().int().min(1), title: text(256), summary: bodyText(20000), repositoryId: uuid.optional(),
  analysisRunId: uuid.optional(), suggestedRepositoryId: uuid.optional(), routingReason: text(500).optional(),
});
export const transferInput = z.strictObject({ previewId: uuid });
export const reasonInput = z.strictObject({ reason: text(500) });
export const manualLinkInput = z.strictObject({ issueNumber: z.number().int().min(1), reason: text(500) });
export const linkAnalysisIssueInput = z.strictObject({
  expectedVersion: z.number().int().min(1), runId: uuid, repositoryId: uuid, issueNumber: z.number().int().positive(),
});

function github(app: App) {
  if (!app.github) throw fail("GITHUB_NOT_CONFIGURED");
  return app.github;
}

async function activeInstallation(db: Db, organizationId: number) {
  const [row] = await db
    .select()
    .from(githubInstallations)
    .where(and(eq(githubInstallations.organizationId, organizationId), ne(githubInstallations.status, "removed")));
  return row ?? null;
}

// ── 설치 연결 (API 명세 14.2) ───────────────────────────────────

export async function startInstallation(app: App, actor: Actor) {
  const gh = github(app);
  if (gh.personal) throw fail("GITHUB_NOT_CONFIGURED");
  const state = randomBytes(24).toString("base64url");
  await app.db.insert(githubSetupStates).values({
    organizationId: actor.organizationId,
    userId: actor.userId,
    stateHash: sha256(state),
    expiresAt: new Date(app.now().getTime() + STATE_TTL_MS),
  });
  return { url: gh.installUrl(state) };
}

/** 설치 복귀. 실패해도 기존 설정은 그대로 두고 화면으로 돌려보낼 결과만 준다. */
export async function completeSetup(app: App, actor: Actor, query: URLSearchParams, requestId: string): Promise<"connected" | "state" | "auth" | "installation" | "config"> {
  if (!app.github || app.github.personal) return "config";
  const state = query.get("state") ?? "";
  const installationId = Number(query.get("installation_id"));
  const code = query.get("code") ?? "";
  const now = app.now();
  const [row] = await app.db.select().from(githubSetupStates).where(eq(githubSetupStates.stateHash, sha256(state)));
  if (!row || row.usedAt || row.expiresAt <= now || row.userId !== actor.userId || row.organizationId !== actor.organizationId) return "state";
  await app.db.update(githubSetupStates).set({ usedAt: now }).where(eq(githubSetupStates.id, row.id));
  if (!code || !Number.isSafeInteger(installationId) || installationId <= 0) return "auth";
  // 복귀 주소의 installation_id 만으로는 연결 권한을 증명하지 못한다. 사용자 인증으로 그 설치에 접근할 수 있는지 확인한다.
  const verified = await app.github.verifyInstallation(code, installationId).catch(() => null);
  if (!verified) return "installation";
  const [taken] = await app.db.select().from(githubInstallations).where(eq(githubInstallations.installationId, installationId));
  if (taken && taken.organizationId !== actor.organizationId) return "installation";
  const repos = await app.github.listRepositories(installationId).catch(() => null);
  if (!repos) return "installation";
  await app.db.transaction((tx) => connectAccount(tx, actor, { installationId, ...verified }, repos, now, requestId));
  return "connected";
}

/** 이 연결을 조직의 활성 연결로 만들고 저장소 목록을 맞춘다. 개인 토큰의 installationId 는 -(GitHub 사용자 ID)다. */
export async function connectAccount(tx: Tx, actor: Actor, account: { installationId: number; accountLogin: string; accountType: "Organization" | "User" }, repos: GitHubRepo[], now: Date, requestId: string) {
  const current = await activeInstallation(tx, actor.organizationId);
  if (current && current.installationId !== account.installationId) {
    await tx.update(githubInstallations).set({ status: "removed", updatedAt: now }).where(eq(githubInstallations.id, current.id));
  }
  const values = { accountLogin: account.accountLogin, accountType: account.accountType, connectedBy: actor.userId };
  const [taken] = await tx.select().from(githubInstallations).where(eq(githubInstallations.installationId, account.installationId));
  if (taken && taken.organizationId !== actor.organizationId) throw fail("REPOSITORY_NOT_USABLE");
  const [installation] = taken
    ? await tx.update(githubInstallations).set({ ...values, status: "active", updatedAt: now }).where(eq(githubInstallations.id, taken.id)).returning()
    : await tx.insert(githubInstallations).values({ ...values, organizationId: actor.organizationId, installationId: account.installationId }).returning();
  await adoptRepos(tx, installation, repos);
  await syncRepos(tx, installation, repos, now);
  await audit(tx, { actor, requestId }, { action: "github.connected", targetType: "github_installation", targetId: installation.publicId, after: { accountLogin: account.accountLogin } });
}

/** 개인 토큰 연결을 끊는다. App 설치는 건드리지 않는다. */
export async function dropTokenAccount(tx: Tx, organizationId: number, now: Date) {
  await tx.update(githubInstallations).set({ status: "removed", updatedAt: now })
    .where(and(eq(githubInstallations.organizationId, organizationId), ne(githubInstallations.status, "removed"), lt(githubInstallations.installationId, 0)));
}

/** 토큰을 바꾸거나 토큰과 App을 오가도 프로젝트의 저장소 연결이 이어지게, 같은 저장소의 행을 새 연결로 옮긴다. */
async function adoptRepos(tx: Tx, installation: typeof githubInstallations.$inferSelect, repos: GitHubRepo[]) {
  const rows = await tx.select({ id: githubRepositories.id, repoId: githubRepositories.repoId, ref: githubInstallations.id, from: githubInstallations.installationId })
    .from(githubRepositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(eq(githubRepositories.organizationId, installation.organizationId))
    .orderBy(desc(githubRepositories.syncedAt), desc(githubRepositories.id));
  const own = new Set(rows.filter((row) => row.ref === installation.id).map((row) => row.repoId));
  for (const { repoId } of repos) {
    if (own.has(repoId)) continue;
    const old = rows.find((row) => row.repoId === repoId && (row.from < 0 || installation.installationId < 0));
    if (old) await tx.update(githubRepositories).set({ installationRef: installation.id }).where(eq(githubRepositories.id, old.id));
  }
}

async function syncRepos(tx: Db, installation: typeof githubInstallations.$inferSelect, repos: { repoId: number; fullName: string; isPrivate: boolean }[], now: Date) {
  const existing = await tx.select().from(githubRepositories).where(eq(githubRepositories.installationRef, installation.id));
  for (const repo of repos) {
    const found = existing.find((r) => r.repoId === repo.repoId);
    if (found) {
      await tx.update(githubRepositories).set({ fullName: repo.fullName, isPrivate: repo.isPrivate, accessible: true, syncedAt: now }).where(eq(githubRepositories.id, found.id));
    } else {
      await tx.insert(githubRepositories).values({ organizationId: installation.organizationId, installationRef: installation.id, ...repo, syncedAt: now });
    }
  }
  const gone = existing.filter((r) => !repos.some((repo) => repo.repoId === r.repoId) && r.accessible);
  if (gone.length) await tx.update(githubRepositories).set({ accessible: false, syncedAt: now }).where(inArray(githubRepositories.id, gone.map((r) => r.id)));
}

export async function installationView(app: App, actor: Actor) {
  const installation = await activeInstallation(app.db, actor.organizationId);
  const repos = installation
    ? await app.db.select().from(githubRepositories).where(eq(githubRepositories.installationRef, installation.id)).orderBy(githubRepositories.fullName)
    : [];
  return {
    configured: !!app.github,
    mode: app.github ? (app.github.personal ? ("token" as const) : ("app" as const)) : null,
    installation: installation ? { id: installation.publicId, accountLogin: installation.accountLogin, accountType: installation.accountType, status: installation.status } : null,
    repositories: repos.map((r) => ({ id: r.publicId, fullName: r.fullName, isPrivate: r.isPrivate, accessible: r.accessible, allowed: r.allowed })),
    settingsVersion: installation?.settingsVersion ?? 0,
  };
}

export async function setAllowedRepositories(app: App, actor: Actor, input: z.infer<typeof reposInput>, requestId: string) {
  const reallowed: number[] = [];
  await app.db.transaction(async (tx) => {
    const [installation] = await tx
      .select()
      .from(githubInstallations)
      .where(and(eq(githubInstallations.organizationId, actor.organizationId), ne(githubInstallations.status, "removed")))
      .for("update");
    if (!installation) throw fail("REPOSITORY_NOT_USABLE");
    if (installation.settingsVersion !== input.settingsVersion) throw fail("VERSION_CONFLICT");
    const repos = await tx.select().from(githubRepositories).where(eq(githubRepositories.installationRef, installation.id));
    const ids = new Set(input.repositoryIds);
    for (const id of ids) {
      const repo = repos.find((r) => r.publicId === id);
      if (!repo || !repo.accessible) throw invalid("repositoryIds", "NOT_ALLOWED");
    }
    for (const repo of repos) {
      const allowed = ids.has(repo.publicId);
      if (repo.allowed !== allowed) await tx.update(githubRepositories).set({ allowed }).where(eq(githubRepositories.id, repo.id));
      if (!repo.allowed && allowed) reallowed.push(repo.id);
    }
    await tx.update(githubInstallations).set({ settingsVersion: installation.settingsVersion + 1, updatedAt: app.now() }).where(eq(githubInstallations.id, installation.id));
    await audit(tx, { actor, requestId }, {
      action: "github.repositories_set",
      targetType: "github_installation",
      targetId: installation.publicId,
      before: repos.filter((r) => r.allowed).map((r) => r.fullName),
      after: repos.filter((r) => ids.has(r.publicId)).map((r) => r.fullName),
    });
  });
  // 다시 허용된 저장소의 작업 이슈를 현재 값으로 맞춘다(코드·상태 정의서 15.6). 실패해도 설정은 저장됐다.
  for (const id of reallowed) await resyncRepository(app, id).catch(() => undefined);
  return installationView(app, actor);
}

export async function syncInstallation(app: App, actor: Actor) {
  const gh = github(app);
  const installation = await activeInstallation(app.db, actor.organizationId);
  if (!installation) throw fail("REPOSITORY_NOT_USABLE");
  const repos = await gh.listRepositories(installation.installationId).catch((error: unknown) => {
    throw error instanceof GitHubError && error.kind === "permission" ? fail("REPOSITORY_NOT_USABLE") : error;
  });
  await app.db.transaction((tx) => syncRepos(tx, installation, repos, app.now()));
  return installationView(app, actor);
}

export async function disconnect(app: App, actor: Actor, requestId: string) {
  const installation = await activeInstallation(app.db, actor.organizationId);
  if (installation) {
    await app.db.transaction(async (tx) => {
      await tx.update(githubInstallations).set({ status: "removed", updatedAt: app.now() }).where(eq(githubInstallations.id, installation.id));
      await audit(tx, { actor, requestId }, { action: "github.disconnected", targetType: "github_installation", targetId: installation.publicId });
    });
  }
  return installationView(app, actor);
}

// ── 프로젝트 저장소 (14.3) ──────────────────────────────────────

export async function repositoryOptions(app: App, actor: Actor) {
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
  const installation = await activeInstallation(app.db, actor.organizationId);
  if (!installation || installation.status !== "active") return { items: [] };
  const rows = await app.db
    .select()
    .from(githubRepositories)
    .where(and(eq(githubRepositories.installationRef, installation.id), eq(githubRepositories.allowed, true), eq(githubRepositories.accessible, true)))
    .orderBy(githubRepositories.fullName);
  return { items: rows.map((r) => ({ id: r.publicId, fullName: r.fullName, isPrivate: r.isPrivate })) };
}

export { projectRepositoryView, transferView };

// ── 이관 (14.4) ─────────────────────────────────────────────────

async function event(tx: Db, ticketId: number, actorUserId: number | null, kind: TicketEventKind, detail: Record<string, unknown>) {
  await tx.insert(ticketEvents).values({ ticketId, kind, isPublic: false, actorUserId, detail });
}

/** 이관 본문의 허용 목록(API 명세 14.4). 고객 연락처·고객사 이름·내부 메모·첨부는 넣지 않는다. */
export function composeIssueBody(app: App, ticket: typeof tickets.$inferSelect, summary: string, isPrivate: boolean, includeTicketFields = true) {
  const parts = [summary.trim()];
  const section = (title: string, value: string | null) => value && parts.push(`### ${title}\n${value.trim()}`);
  if (includeTicketFields && ticket.type === "bug") {
    section("재현 절차", ticket.reproSteps);
    section("기대 결과", ticket.expectedResult);
    section("환경", ticket.environment);
  }
  if (includeTicketFields && ticket.type === "improvement") {
    section("기대 결과", ticket.expectedResult);
    section("완료 기준", ticket.doneCriteria);
  }
  parts.push("---", isPrivate ? `원본: unknot ${ticketNumber(ticket.number)} — ${app.env.APP_URL}/ops/tickets/${ticket.publicId}` : `원본: unknot ${ticketNumber(ticket.number)}`);
  return parts.join("\n\n");
}
const markerLine = (marker: string) => `<!-- unknot:transfer:${marker} -->`;

/** 이관 대상 저장소(코드·상태 정의서 19.3). 비우면 기본 저장소. 고른 저장소가 프로젝트에 연결돼 있고 쓸 수 있어야 한다. */
async function transferTarget(app: App, db: Db, actor: Actor, ticket: typeof tickets.$inferSelect, pick: { publicId?: string; id?: number }) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  if (ticket.status === "closed" || ticket.status === "resolved") throw fail("INVALID_TRANSITION");
  if (!ticket.projectId) throw fail("REPOSITORY_NOT_USABLE");
  if (!(await canWriteProject(db, actor, ticket.projectId))) throw fail("ACTION_NOT_ALLOWED");
  const target = await targetLink(db, ticket.projectId, pick.publicId, pick.id);
  if (!target) throw fail("REPOSITORY_NOT_USABLE");
  return target;
}

export async function previewTransfer(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof previewInput>) {
  github(app);
  const ticket = await findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(ticketPublicId).data ?? NO_ID));
  if (ticket.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
  // 중복 티켓은 대표에서, 승인 대상은 승인 뒤에 이관한다(코드·상태 정의서 18.1, 18.5).
  await assertNotDuplicate(app.db, ticket.id);
  await assertApproved(app.db, ticket.id);
  const { repo } = await transferTarget(app, app.db, actor, ticket, { publicId: input.repositoryId });
  let triageRunId: number | null = null;
  if (input.analysisRunId) {
    if (!(await triageEnabled(app, app.db, ticket))) throw fail("AI_TRIAGE_DISABLED");
    const { run, analysis } = await routingAnalysis(app.db, ticket, input.analysisRunId);
    const suggested = analysis.repositories.find((candidate) => candidate.id === input.suggestedRepositoryId);
    if (!analysis.draft || !suggested) throw invalid("suggestedRepositoryId", "NOT_ALLOWED");
    if (suggested.id !== repo.publicId && !input.routingReason) throw invalid("routingReason", "REQUIRED");
    triageRunId = run.id;
  } else if (input.suggestedRepositoryId || input.routingReason) throw invalid("analysisRunId", "REQUIRED");
  const [busy] = await app.db
    .select({ id: githubTransfers.id })
    .from(githubTransfers)
    .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.repositoryId, repo.id), inArray(githubTransfers.status, [...ACTIVE])));
  if (busy) throw invalid("repositoryId", "DUPLICATE");
  const body = composeIssueBody(app, ticket, input.summary, repo.isPrivate, !triageRunId);
  if (body.length + 60 > 65536) throw invalid("summary", "TOO_LONG");
  const [preview] = await app.db
    .insert(transferPreviews)
    .values({ ticketId: ticket.id, repositoryId: repo.id, ticketVersion: ticket.version, title: input.title, body, triageRunId,
      routingReason: input.routingReason ?? null, createdBy: actor.userId, expiresAt: new Date(app.now().getTime() + PREVIEW_TTL_MS) })
    .returning();
  return {
    previewId: preview.publicId,
    repository: { id: repo.publicId, fullName: repo.fullName, isPrivate: repo.isPrivate },
    title: preview.title,
    body: `${preview.body}\n\n${markerLine("…")}`,
    expiresAt: iso(preview.expiresAt),
  };
}

export async function requestTransfer(app: App, actor: Actor, ticketPublicId: string, previewPublicId: string, key: string, requestId: string) {
  github(app);
  const result = await app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(ticketPublicId).data ?? NO_ID), tx, true);
    const [same] = await tx
      .select()
      .from(githubTransfers)
      .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.createdBy, actor.userId), eq(githubTransfers.requestKey, key)));
    if (same) return { created: false, transfer: same };
    await assertNotDuplicate(tx, ticket.id);
    await assertApproved(tx, ticket.id);
    // 미리보기가 저장소를 고정한다. 그 뒤 연결을 빼면 PREVIEW_STALE(코드·상태 정의서 19.3).
    const [fixed] = await tx.select().from(transferPreviews).where(and(eq(transferPreviews.publicId, previewPublicId), eq(transferPreviews.ticketId, ticket.id)));
    if (!fixed) throw fail("PREVIEW_STALE");
    const { repo } = await transferTarget(app, tx, actor, ticket, { id: fixed.repositoryId }).catch((error) => {
      throw error instanceof Error && "code" in error && error.code === "REPOSITORY_NOT_USABLE" ? fail("PREVIEW_STALE") : error;
    });
    const [existing] = await tx
      .select()
      .from(githubTransfers)
      .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.repositoryId, repo.id), inArray(githubTransfers.status, [...ACTIVE])));
    if (existing) return { created: false, transfer: existing };
    const [preview] = await tx.select().from(transferPreviews).where(and(eq(transferPreviews.publicId, previewPublicId), eq(transferPreviews.ticketId, ticket.id)));
    if (!preview || preview.createdBy !== actor.userId || preview.expiresAt <= app.now() || preview.ticketVersion !== ticket.version || preview.repositoryId !== repo.id) {
      throw fail("PREVIEW_STALE");
    }
    if (preview.triageRunId !== null &&
      (!(await triageEnabled(app, tx, ticket)) || !(await currentRoutingAnalysis(tx, ticket, preview.triageRunId)))) throw fail("PREVIEW_STALE");
    const marker = randomUUID().replace(/-/g, "");
    const [transfer] = await tx
      .insert(githubTransfers)
      .values({
        organizationId: ticket.organizationId,
        ticketId: ticket.id,
        repositoryId: repo.id,
        marker,
        requestKey: key,
        title: preview.title,
        body: `${preview.body}\n\n${markerLine(marker)}`,
        triageRunId: preview.triageRunId,
        routingReason: preview.routingReason,
        createdBy: actor.userId,
      })
      .returning();
    await tx.update(tickets).set({ version: sql`${tickets.version} + 1`, updatedAt: app.now() }).where(eq(tickets.id, ticket.id));
    await event(tx, ticket.id, actor.userId, "transfer_requested", { transferId: transfer.publicId, repository: repo.fullName });
    await audit(tx, { actor, requestId }, { action: "github.transfer_requested", targetType: "github_transfer", targetId: transfer.publicId,
      reason: preview.routingReason ?? undefined, after: { ticket: ticket.publicId, repository: repo.fullName, triageRunId: preview.triageRunId } });
    // 티켓 변경과 이관 작업 등록은 같은 트랜잭션이다(FSD F-07).
    await app.queue.send(tx, GITHUB_TRANSFER_QUEUE, { transferId: transfer.publicId });
    return { created: true, transfer };
  });
  return { created: result.created, transfer: await transferView(app, actor, result.transfer) };
}

/** 분석에서 찾은 기존 이슈를 연결한다. 이미 다른 티켓이 대표인 경우 관련 티켓에서 처리한다. */
export async function linkAnalysisIssue(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof linkAnalysisIssueInput>, requestId: string) {
  const gh = github(app);
  const where = eq(tickets.publicId, uuid.safeParse(ticketPublicId).data ?? NO_ID);
  const ticket = await findVisible(app, actor, where);
  if (!(await triageEnabled(app, app.db, ticket))) throw fail("AI_TRIAGE_DISABLED");
  const target = await transferTarget(app, app.db, actor, ticket, { publicId: input.repositoryId });
  const { analysis } = await routingAnalysis(app.db, ticket, input.runId);
  if (!analysis.issues.some((issue) => issue.repositoryId === input.repositoryId && issue.number === input.issueNumber)) throw invalid("issueNumber", "NOT_ALLOWED");
  const issue = await gh.getIssue(target.installation.installationId, target.repo.fullName, input.issueNumber);
  if (!issue || issue.number !== input.issueNumber || issue.state !== "open") throw invalid("issueNumber", "NOT_ALLOWED");
  const id = await app.db.transaction(async (tx) => {
    const locked = await findVisible(app, actor, where, tx, true);
    const { repo } = await transferTarget(app, tx, actor, locked, { publicId: input.repositoryId });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`github-issue:${repo.id}:${input.issueNumber}`}, 0))`);
    const [owner] = await tx.select().from(githubTransfers).where(and(eq(githubTransfers.repositoryId, repo.id), eq(githubTransfers.issueNumber, input.issueNumber), eq(githubTransfers.status, "linked")));
    if (owner?.ticketId === locked.id) return owner.id;
    if (owner) throw invalid("issueNumber", "IN_USE");
    if (locked.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    if (!(await triageEnabled(app, tx, locked))) throw fail("AI_TRIAGE_DISABLED");
    await assertNotDuplicate(tx, locked.id);
    await assertApproved(tx, locked.id);
    const { run } = await routingAnalysis(tx, locked, input.runId);
    const [busy] = await tx.select({ id: githubTransfers.id }).from(githubTransfers).where(and(
      eq(githubTransfers.ticketId, locked.id), eq(githubTransfers.repositoryId, repo.id), inArray(githubTransfers.status, [...ACTIVE]),
    ));
    if (busy) throw invalid("repositoryId", "DUPLICATE");
    const [transfer] = await tx.insert(githubTransfers).values({
      organizationId: locked.organizationId, ticketId: locked.id, repositoryId: repo.id, triageRunId: run.id,
      marker: randomUUID().replace(/-/g, ""), requestKey: randomUUID(), title: issue.title.slice(0, 256),
      body: `기존 GitHub 이슈 #${issue.number} 연결`, routingReason: `기존 이슈 #${issue.number} 연결`, createdBy: actor.userId,
    }).returning();
    await linkIssue(app, tx, transfer, issue, "manual", { userId: actor.userId, reason: "AI 분석에서 찾은 기존 GitHub 이슈에 연결" });
    await audit(tx, { actor, requestId }, { action: "github.transfer_existing_linked", targetType: "github_transfer", targetId: transfer.publicId,
      after: { issueNumber: issue.number, repository: repo.fullName, triageRunId: run.id } });
    return transfer.id;
  });
  const [transfer] = await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, id));
  return transferView(app, actor, transfer);
}

async function findTransfer(app: App, actor: Actor, publicId: string, db: Db = app.db) {
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
  const [transfer] = await db.select().from(githubTransfers).where(and(eq(githubTransfers.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(githubTransfers.organizationId, actor.organizationId)));
  if (!transfer) throw fail("RESOURCE_NOT_FOUND");
  await findVisible(app, actor, eq(tickets.id, transfer.ticketId), db);
  return transfer;
}

export async function getTransfer(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string) {
  const transfer = await findTransfer(app, actor, transferPublicId);
  const [ticket] = await app.db.select({ publicId: tickets.publicId }).from(tickets).where(eq(tickets.id, transfer.ticketId));
  if (ticket.publicId !== ticketPublicId) throw fail("RESOURCE_NOT_FOUND");
  return transferView(app, actor, transfer);
}

// ── 복구 명령 ───────────────────────────────────────────────────

async function lockTransfer(tx: Tx, id: number) {
  const [row] = await tx.select().from(githubTransfers).where(eq(githubTransfers.id, id)).for("update");
  return row;
}

async function linkIssue(app: App, tx: Tx, transfer: Transfer, issue: GitHubIssue, kind: "created" | "reconciled" | "manual", by: { userId: number | null; reason?: string }) {
  const now = app.now();
  await tx
    .update(githubTransfers)
    .set({
      status: "linked",
      issueNumber: issue.number,
      issueUrl: issue.url,
      issueState: issue.state,
      issueStateReason: issue.stateReason,
      issueSyncedAt: now,
      linkKind: kind,
      linkedAt: now,
      errorKind: null,
      errorMessage: null,
      ...(kind === "manual" ? { decidedBy: by.userId, decisionReason: by.reason ?? null } : {}),
      updatedAt: now,
    })
    .where(eq(githubTransfers.id, transfer.id));
  await tx.update(tickets).set({ version: sql`${tickets.version} + 1`, updatedAt: now }).where(eq(tickets.id, transfer.ticketId));
  await event(tx, transfer.ticketId, by.userId, "transfer_linked", { transferId: transfer.publicId, issueNumber: issue.number, kind });
  // GitHub Project 등록(코드·상태 정의서 15.5).
  await enqueueProjectItem(app, tx, transfer.id);
}

async function failTransfer(app: App, tx: Tx, transfer: Transfer, status: "not_created" | "needs_review" | "queued", error: GitHubError | { kind: GitHubError["kind"]; message: string }) {
  await tx
    .update(githubTransfers)
    .set({ status, errorKind: error.kind, errorMessage: error.message.slice(0, 500), updatedAt: app.now() })
    .where(eq(githubTransfers.id, transfer.id));
  if (status === "queued") return;
  await event(tx, transfer.ticketId, null, "transfer_failed", { transferId: transfer.publicId, status, errorKind: error.kind });
  const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, transfer.ticketId));
  // 이관한 사람, 티켓 담당자, 그 저장소의 담당자(코드·상태 정의서 19.6).
  const owners = (await repoOwners(tx, transfer.repositoryId)).map((o) => o.userId);
  await notify(app, tx, {
    kind: "transfer_failed",
    organizationId: transfer.organizationId,
    userIds: [transfer.createdBy, ...(ticket.assigneeUserId ? [ticket.assigneeUserId] : []), ...owners],
    ticket,
    detail: { status },
  });
}

/** 이관 작업(워커). 이슈를 한 번만 만드는 규칙은 issue-creation.ts 에 있다. */
export async function processTransfer(app: App, transferPublicId: string) {
  const [found] = await app.db.select().from(githubTransfers).where(eq(githubTransfers.publicId, transferPublicId));
  if (!found) return "missing" as const;
  const started = await app.db.transaction(async (tx) => {
    const transfer = await lockTransfer(tx, found.id);
    if (transfer.status !== "queued") return null;
    const context = await repoContext(tx, transfer.repositoryId);
    if (!app.github || !context || context.installation.status !== "active" || !context.repo.allowed || !context.repo.accessible) {
      await failTransfer(app, tx, transfer, "not_created", { kind: "config", message: app.github ? "저장소를 쓸 수 없습니다(설치·허용·접근 확인)." : "GitHub 설정이 없습니다." });
      return null;
    }
    const now = app.now();
    const [updated] = await tx
      .update(githubTransfers)
      .set({ status: "in_progress", attempts: transfer.attempts + 1, lastAttemptAt: now, updatedAt: now })
      .where(eq(githubTransfers.id, transfer.id))
      .returning();
    return { transfer: updated, context };
  });
  if (!started) return "skipped" as const;
  const { transfer, context } = started;
  return createIssueOnce(app, context, transfer, {
    linked: (issue, reconciled) => app.db.transaction((tx) => linkIssue(app, tx, transfer, issue, reconciled ? "reconciled" : "created", { userId: null })),
    failed: (status, error) => app.db.transaction((tx) => failTransfer(app, tx, transfer, status, error)),
  });
}

/**
 * 진행 중으로 남은 이관을 확인 필요로 넘긴다(코드·상태 정의서 10.1). 워커가 GitHub 호출 도중 멈추면 이슈가 만들어졌는지 알 수 없고,
 * 다시 온 큐 작업은 queued 가 아니라서 건너뛴다. 확인 필요가 되면 다시 대조·수동 연결·미생성 확정으로 풀 수 있다.
 */
export async function sweepStaleTransfers(app: App) {
  const stale = staleCondition(app, githubTransfers);
  const rows = await app.db.select({ id: githubTransfers.id }).from(githubTransfers).where(stale).orderBy(asc(githubTransfers.lastAttemptAt), asc(githubTransfers.id)).limit(200);
  return moveStale(rows.map((row) => row.id), "이관", (id) =>
    app.db.transaction(async (tx) => {
      const [transfer] = await tx.select().from(githubTransfers).where(and(eq(githubTransfers.id, id), stale)).for("update");
      if (!transfer) return false;
      await failTransfer(app, tx, transfer, "needs_review", { kind: "unknown", message: STALE_MESSAGE });
      return true;
    }),
  );
}

/** 복구 명령의 대상: 경로의 티켓에 속한 이관이어야 한다(API·연동 명세 §9). */
async function command(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, check: (t: Transfer) => void) {
  const transfer = await findTransfer(app, actor, transferPublicId);
  const [ticket] = await app.db.select({ publicId: tickets.publicId }).from(tickets).where(eq(tickets.id, transfer.ticketId));
  if (ticket.publicId !== ticketPublicId) throw fail("RESOURCE_NOT_FOUND");
  check(transfer);
  return transfer;
}

const mineOrAdmin = (actor: Actor) => (t: Transfer) => {
  if (t.createdBy !== actor.userId && actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
};
const adminOnly = (actor: Actor) => () => {
  if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
};

export async function retryTransfer(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, requestId: string) {
  github(app);
  const transfer = await command(app, actor, ticketPublicId, transferPublicId, mineOrAdmin(actor));
  // 이미 연결됐으면 기존 연결을 돌려준다(API·연동 명세 §9).
  if (transfer.status === "linked") return { accepted: false, transfer: await transferView(app, actor, transfer) };
  await app.db.transaction(async (tx) => {
    const locked = await lockTransfer(tx, transfer.id);
    if (locked.status !== "not_created") throw fail("INVALID_TRANSITION");
    // 같은 식별표를 쓰고, 워커가 만들기 전에 대조를 한 번 더 한다.
    await tx.update(githubTransfers).set({ status: "queued", errorKind: null, errorMessage: null, attempts: 0, updatedAt: app.now() }).where(eq(githubTransfers.id, locked.id));
    await audit(tx, { actor, requestId }, { action: "github.transfer_retried", targetType: "github_transfer", targetId: locked.publicId });
    await app.queue.send(tx, GITHUB_TRANSFER_QUEUE, { transferId: locked.publicId });
  });
  return { accepted: true, transfer: await transferView(app, actor, (await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, transfer.id)))[0]) };
}

export async function reconcileTransfer(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, requestId: string) {
  github(app);
  const transfer = await command(app, actor, ticketPublicId, transferPublicId, mineOrAdmin(actor));
  if (transfer.status !== "needs_review") throw fail("INVALID_TRANSITION");
  const context = await repoContext(app.db, transfer.repositoryId);
  if (!context || context.installation.status !== "active") throw fail("REPOSITORY_NOT_USABLE");
  // 대조에서는 새 이슈를 만들지 않는다.
  const candidates = await markedIssues(app, context, transfer.marker);
  await app.db.transaction(async (tx) => {
    const locked = await lockTransfer(tx, transfer.id);
    if (locked.status !== "needs_review") throw fail("INVALID_TRANSITION");
    await tx.update(githubTransfers).set({ reconciledAt: app.now(), reconcileCandidates: candidates.length, updatedAt: app.now() }).where(eq(githubTransfers.id, locked.id));
    if (candidates.length === 1) await linkIssue(app, tx, locked, candidates[0], "reconciled", { userId: actor.userId });
    await audit(tx, { actor, requestId }, { action: "github.transfer_reconciled", targetType: "github_transfer", targetId: locked.publicId, after: { candidates: candidates.map((c) => c.number) } });
  });
  return transferView(app, actor, (await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, transfer.id)))[0]);
}

export async function confirmNotCreated(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, reason: string, requestId: string) {
  const transfer = await command(app, actor, ticketPublicId, transferPublicId, adminOnly(actor));
  await app.db.transaction(async (tx) => {
    const t = await lockTransfer(tx, transfer.id);
    const waited = t.lastAttemptAt && app.now().getTime() - t.lastAttemptAt.getTime() >= NOT_CREATED_WAIT_MS;
    if (t.status !== "needs_review") throw fail("INVALID_TRANSITION");
    // 직전 대조가 0건이고 마지막 생성 시도 뒤 대기 시간이 지나야 한다. 못 채우면 422(API·연동 명세 §9).
    if (t.reconcileCandidates !== 0 || !t.reconciledAt) throw invalid("reconcile", "REQUIRED");
    if (!waited) throw invalid("lastAttemptAt", "TOO_SHORT");
    await tx.update(githubTransfers).set({ status: "not_created", decidedBy: actor.userId, decisionReason: reason, updatedAt: app.now() }).where(eq(githubTransfers.id, t.id));
    await event(tx, t.ticketId, actor.userId, "transfer_failed", { transferId: t.publicId, status: "not_created", confirmed: true });
    await audit(tx, { actor, requestId }, { action: "github.transfer_not_created", targetType: "github_transfer", targetId: t.publicId, reason });
  });
  return transferView(app, actor, (await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, transfer.id)))[0]);
}

export async function manualLink(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, input: z.infer<typeof manualLinkInput>, requestId: string) {
  const gh = github(app);
  const transfer = await command(app, actor, ticketPublicId, transferPublicId, adminOnly(actor));
  if (transfer.status !== "needs_review") throw fail("INVALID_TRANSITION");
  const context = await repoContext(app.db, transfer.repositoryId);
  const issue = await gh.getIssue(context.installation.installationId, context.repo.fullName, input.issueNumber);
  if (!issue) throw invalid("issueNumber", "NOT_ALLOWED");
  const [taken] = await app.db
    .select({ id: githubTransfers.id })
    .from(githubTransfers)
    .where(and(eq(githubTransfers.repositoryId, transfer.repositoryId), eq(githubTransfers.issueNumber, input.issueNumber), eq(githubTransfers.status, "linked")));
  if (taken) throw invalid("issueNumber", "IN_USE");
  await app.db.transaction(async (tx) => {
    const locked = await lockTransfer(tx, transfer.id);
    if (locked.status !== "needs_review") throw fail("INVALID_TRANSITION");
    await linkIssue(app, tx, locked, issue, "manual", { userId: actor.userId, reason: input.reason });
    await audit(tx, { actor, requestId }, { action: "github.transfer_manual_link", targetType: "github_transfer", targetId: locked.publicId, reason: input.reason, after: { issueNumber: input.issueNumber, candidates: locked.reconcileCandidates } });
  });
  return transferView(app, actor, (await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, transfer.id)))[0]);
}

export async function unlinkTransfer(app: App, actor: Actor, ticketPublicId: string, transferPublicId: string, reason: string, requestId: string) {
  const transfer = await command(app, actor, ticketPublicId, transferPublicId, adminOnly(actor));
  if (transfer.status !== "linked") throw fail("INVALID_TRANSITION");
  const [merged] = await app.db.select({ id: pullRequestLinks.id }).from(pullRequestLinks).where(and(eq(pullRequestLinks.transferId, transfer.id), eq(pullRequestLinks.state, "merged")));
  if (merged) throw fail("INVALID_TRANSITION");
  const context = await repoContext(app.db, transfer.repositoryId);
  // 이슈는 닫지 않고 해제했다는 댓글만 남긴다. 댓글이 실패해도 해제는 한다.
  if (app.github && context.installation.status === "active") {
    await app.github.comment(context.installation.installationId, context.repo.fullName, transfer.issueNumber!, "unknot 티켓과의 연결을 해제했습니다.").catch(() => undefined);
  }
  await app.db.transaction(async (tx) => {
    const locked = await lockTransfer(tx, transfer.id);
    if (locked.status !== "linked") throw fail("INVALID_TRANSITION");
    await tx.update(githubTransfers).set({ status: "unlinked", unlinkedAt: app.now(), decidedBy: actor.userId, decisionReason: reason, updatedAt: app.now() }).where(eq(githubTransfers.id, locked.id));
    await tx.update(tickets).set({ version: sql`${tickets.version} + 1`, updatedAt: app.now() }).where(eq(tickets.id, locked.ticketId));
    await event(tx, locked.ticketId, actor.userId, "transfer_unlinked", { transferId: locked.publicId, issueNumber: locked.issueNumber, reason });
    await audit(tx, { actor, requestId }, { action: "github.transfer_unlinked", targetType: "github_transfer", targetId: locked.publicId, reason });
  });
  return transferView(app, actor, (await app.db.select().from(githubTransfers).where(eq(githubTransfers.id, transfer.id)))[0]);
}

// ── 웹훅 (14.6, 코드·상태 정의서 10.5) ──────────────────────────

const HANDLED = new Set(["installation", "installation_repositories", "issues", "pull_request", ...DEPLOY_EVENTS]);

/** 서명을 원본 바이트로 확인하고, 아는 설치의 전달만 저장해 워커에 넘긴다. */
export async function receiveWebhook(app: App, raw: Uint8Array, headers: Headers): Promise<202 | 204> {
  if (!app.github) throw fail("RESOURCE_NOT_FOUND");
  if (!app.github.verifySignature(raw, headers.get("x-hub-signature-256"))) throw fail("AUTH_REQUIRED");
  const deliveryId = headers.get("x-github-delivery") ?? "";
  const event = headers.get("x-github-event") ?? "";
  if (!deliveryId || deliveryId.length > 100) throw fail("INVALID_REQUEST");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(raw).toString("utf8")) as Record<string, unknown>;
  } catch {
    throw fail("INVALID_REQUEST");
  }
  if (!HANDLED.has(event)) return 204;
  const installationId = Number((payload.installation as { id?: number } | undefined)?.id);
  if (!installationId) return 204;
  const [known] = await app.db.select({ id: githubInstallations.id }).from(githubInstallations).where(eq(githubInstallations.installationId, installationId));
  if (!known) return 204;
  const repo = payload.repository as { id?: number } | undefined;
  const subject: Record<string, unknown> = {};
  if (event === "issues") subject.issueNumber = (payload.issue as { number?: number } | undefined)?.number;
  if (event === "pull_request") {
    subject.prNumber = (payload.pull_request as { number?: number } | undefined)?.number;
    subject.releaseRevision = releasePullRevision(payload.pull_request);
  }
  if (event === "installation_repositories") {
    const pick = (list: unknown) => ((list as { id: number; full_name: string; private: boolean }[] | undefined) ?? []).map((r) => ({ repoId: r.id, fullName: r.full_name, isPrivate: r.private }));
    subject.added = pick(payload.repositories_added);
    subject.removed = pick(payload.repositories_removed);
  }
  if (DEPLOY_EVENTS.has(event)) Object.assign(subject, deploymentSubject(event, payload));
  return app.db.transaction(async (tx) => {
    const inserted = await tx
      .insert(webhookDeliveries)
      .values({ deliveryId, event, action: typeof payload.action === "string" ? payload.action.slice(0, 50) : null, installationId, repoId: repo?.id ?? null, subject })
      .onConflictDoNothing()
      .returning();
    if (!inserted.length) return 204;
    await app.queue.send(tx, GITHUB_WEBHOOK_QUEUE, { deliveryId });
    return 202;
  });
}

/** 연결된 이관의 이슈 상태와 연결 PR을 GitHub 현재 값으로 맞춘다. 이벤트 순서와 상관없이 현재 값이 이긴다. */
async function refreshTransfer(app: App, transfer: Transfer, installationId: number, fullName: string) {
  const gh = app.github!;
  const issue = await gh.getIssue(installationId, fullName, transfer.issueNumber!);
  const pulls = issue ? await gh.linkedPullRequests(installationId, fullName, transfer.issueNumber!) : [];
  await app.db.transaction(async (tx) => {
    const locked = await lockTransfer(tx, transfer.id);
    if (locked.status !== "linked") return;
    const now = app.now();
    if (issue && (issue.state !== locked.issueState || issue.stateReason !== locked.issueStateReason)) {
      await event(tx, locked.ticketId, null, "issue_state_changed", { issueNumber: locked.issueNumber, from: locked.issueState, to: issue.state, reason: issue.stateReason });
    }
    await tx
      .update(githubTransfers)
      .set({ ...(issue ? { issueState: issue.state, issueStateReason: issue.stateReason } : {}), issueSyncedAt: now, updatedAt: now })
      .where(eq(githubTransfers.id, locked.id));
    const known = await tx.select().from(pullRequestLinks).where(eq(pullRequestLinks.transferId, locked.id));
    for (const pull of pulls) {
      const before = known.find((k) => k.prNumber === pull.number);
      const values = {
        title: pull.title.slice(0, 256),
        url: pull.url,
        state: pull.state,
        draft: pull.draft,
        mergedAt: pull.mergedAt ? new Date(pull.mergedAt) : null,
        mergeCommitSha: pull.mergeCommitSha && /^[0-9a-f]{40}$/.test(pull.mergeCommitSha) ? pull.mergeCommitSha : null,
        syncedAt: now,
      };
      if (before) await tx.update(pullRequestLinks).set(values).where(eq(pullRequestLinks.id, before.id));
      else await tx.insert(pullRequestLinks).values({ transferId: locked.id, prNumber: pull.number, ...values });
      if (!before || before.state !== pull.state) {
        await event(tx, locked.ticketId, null, "pull_request_changed", { prNumber: pull.number, from: before?.state ?? null, to: pull.state });
        // 새로 병합된 PR은 변경 집합을 바꾼다: 그 전 QA는 최신이 아니게 된다.
        if (pull.state === "merged") await bumpChangeSet(tx, locked.ticketId, null, "merged", { prNumber: pull.number });
      }
    }
  });
}

export async function processWebhook(app: App, deliveryId: string) {
  const [delivery] = await app.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, deliveryId));
  if (!delivery || delivery.status === "processed" || delivery.status === "ignored") return "skipped";
  const finish = (status: "processed" | "ignored" | "failed", error?: string) =>
    app.db
      .update(webhookDeliveries)
      .set({ status, attempts: sql`${webhookDeliveries.attempts} + 1`, processedAt: app.now(), errorMessage: error?.slice(0, 500) ?? null })
      .where(eq(webhookDeliveries.id, delivery.id));
  const [installation] = await app.db.select().from(githubInstallations).where(eq(githubInstallations.installationId, delivery.installationId!));
  if (!installation || !app.github) {
    await finish("ignored");
    return "ignored";
  }
  try {
    const subject = delivery.subject as {
      issueNumber?: number; prNumber?: number; added?: { repoId: number; fullName: string; isPrivate: boolean }[]; removed?: { repoId: number }[];
      releaseRevision?: ReturnType<typeof releasePullRevision>;
    };
    if (delivery.event === "installation") {
      const status = delivery.action === "deleted" ? "removed" : delivery.action === "suspend" ? "suspended" : delivery.action === "unsuspend" ? "active" : null;
      if (status && !(installation.status === "removed" && status === "active")) {
        await app.db.update(githubInstallations).set({ status, updatedAt: app.now() }).where(eq(githubInstallations.id, installation.id));
      }
    } else if (delivery.event === "installation_repositories") {
      await app.db.transaction(async (tx) => {
        for (const repo of subject.added ?? []) {
          await tx
            .insert(githubRepositories)
            .values({ organizationId: installation.organizationId, installationRef: installation.id, ...repo, syncedAt: app.now() })
            .onConflictDoUpdate({ target: [githubRepositories.installationRef, githubRepositories.repoId], set: { accessible: true, fullName: repo.fullName, isPrivate: repo.isPrivate, syncedAt: app.now() } });
        }
        const removed = (subject.removed ?? []).map((r) => r.repoId);
        if (removed.length) {
          await tx
            .update(githubRepositories)
            .set({ accessible: false, syncedAt: app.now() })
            .where(and(eq(githubRepositories.installationRef, installation.id), inArray(githubRepositories.repoId, removed)));
        }
      });
      const added = (subject.added ?? []).map((r) => r.repoId);
      if (added.length) {
        const rows = await app.db.select({ id: githubRepositories.id }).from(githubRepositories).where(and(eq(githubRepositories.installationRef, installation.id), inArray(githubRepositories.repoId, added)));
        for (const row of rows) await resyncRepository(app, row.id);
      }
    } else {
      const [repo] = await app.db
        .select()
        .from(githubRepositories)
        .where(and(eq(githubRepositories.installationRef, installation.id), eq(githubRepositories.repoId, delivery.repoId ?? -1)));
      if (!repo) {
        await finish("ignored");
        return "ignored";
      }
      if (DEPLOY_EVENTS.has(delivery.event)) {
        const result = await handleDeploymentEvent(app, installation, repo, delivery);
        await finish(result);
        return result;
      }
      const releaseChanged = delivery.event === "pull_request" && subject.releaseRevision
        ? await invalidateReleaseQa(app, repo.id, subject.releaseRevision)
        : false;
      // 작업 이슈(F-23): 연결된 작업 동기화 또는 가져오기.
      const taskSynced = delivery.event === "issues" ? await syncIssueEvent(app, repo.id, subject.issueNumber!) : false;
      const issueNumbers =
        delivery.event === "issues"
          ? [subject.issueNumber!]
          : await app.github.closingIssues(installation.installationId, repo.fullName, subject.prNumber!);
      const linked = issueNumbers.length
        ? await app.db
            .select()
            .from(githubTransfers)
            .where(and(eq(githubTransfers.repositoryId, repo.id), eq(githubTransfers.status, "linked"), inArray(githubTransfers.issueNumber, issueNumbers)))
        : [];
      // PR이 더는 그 이슈를 닫지 않게 바뀐 경우도 맞추려고, 이 PR을 이미 연결한 이관도 다시 읽는다.
      const withPr =
        delivery.event === "pull_request"
          ? await app.db
              .select({ transfer: githubTransfers })
              .from(pullRequestLinks)
              .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
              .where(and(eq(pullRequestLinks.prNumber, subject.prNumber!), eq(githubTransfers.repositoryId, repo.id), eq(githubTransfers.status, "linked")))
          : [];
      const targets = [...linked, ...withPr.map((w) => w.transfer)].filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i);
      if (!targets.length) {
        const status = taskSynced || releaseChanged ? "processed" : "ignored";
        await finish(status);
        return status;
      }
      for (const transfer of targets) await refreshTransfer(app, transfer, installation.installationId, repo.fullName);
    }
    await finish("processed");
    return "processed";
  } catch (error) {
    await app.db.update(webhookDeliveries).set({ attempts: sql`${webhookDeliveries.attempts} + 1`, errorMessage: (error as Error).message.slice(0, 500) }).where(eq(webhookDeliveries.id, delivery.id));
    throw error;
  }
}

/** 마지막 시도까지 실패한 웹훅을 failed 로 둔다(워커가 부른다). */
export async function markWebhookFailed(app: App, deliveryId: string) {
  await app.db.update(webhookDeliveries).set({ status: "failed", processedAt: app.now() }).where(and(eq(webhookDeliveries.deliveryId, deliveryId), eq(webhookDeliveries.status, "received")));
}

/** 정리 작업: 쓴 state, 만료된 미리보기, 30일 지난 웹훅 기록. */
export async function cleanupGitHub(db: Db, now = new Date()) {
  await db.delete(githubSetupStates).where(lt(githubSetupStates.expiresAt, now));
  await db.delete(transferPreviews).where(lt(transferPreviews.expiresAt, new Date(now.getTime() - 86_400_000)));
  await db.delete(webhookDeliveries).where(lt(webhookDeliveries.receivedAt, new Date(now.getTime() - 30 * 86_400_000)));
}
