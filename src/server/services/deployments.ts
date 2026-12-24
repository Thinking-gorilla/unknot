import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { App } from "../app";
import {
  checkRuns,
  deploymentRecords,
  deploymentTicketLinks,
  githubInstallations,
  githubRepositories,
  githubTransfers,
  projectItems,
  projectRepositories,
  projects,
  pullRequestLinks,
  ticketEvents,
  tickets,
  type DeploymentKind,
  type DeploymentResult,
} from "../db/schema";
import { GitHubError } from "../integrations/github";
import { GITHUB_PROJECT_ITEM_QUEUE } from "../integrations/queue";
import type { Db } from "./accounts";
import { dispatchChannels } from "./channels";
import { repoOwners } from "./development";
import { notify } from "./notify";
import { iso } from "./paging";

/** GitHub Projects·CI·릴리스·배포 기록(코드·상태 정의서 15장). github.ts 와 순환하지 않도록 이 파일은 github.ts 를 읽지 않는다. */

type Repo = typeof githubRepositories.$inferSelect;
type Record_ = typeof deploymentRecords.$inferSelect;
const MAX_ATTEMPTS = 5;
const PRODUCTION = /^(production|prod|live)$/i;

export const DEPLOY_EVENTS = new Set(["check_run", "deployment_status", "release", "deployment_review"]);

const str = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 웹훅을 받을 때 저장할 부분만 뽑는다(처리는 워커). */
export function deploymentSubject(event: string, payload: Record<string, unknown>): Record<string, unknown> {
  const p = payload as Record<string, Record<string, unknown> | undefined>;
  if (event === "check_run") {
    const c = p.check_run ?? {};
    return {
      checkRun: {
        id: num(c.id),
        headSha: str(c.head_sha, 64),
        name: str(c.name, 200),
        status: str(c.status, 20),
        conclusion: str(c.conclusion, 30),
        url: str(c.html_url, 500),
        prNumbers: ((c.pull_requests as { number?: number }[] | undefined) ?? []).map((x) => x.number).filter((x): x is number => typeof x === "number"),
        at: str(c.completed_at, 40) ?? str(c.started_at, 40),
      },
    };
  }
  if (event === "deployment_status") {
    const d = p.deployment ?? {};
    const s = p.deployment_status ?? {};
    const extra = (d.payload && typeof d.payload === "object" ? d.payload : {}) as Record<string, unknown>;
    return {
      deployment: {
        id: num(d.id),
        sha: str(d.sha, 64),
        ref: str(d.ref, 255),
        environment: str(d.environment, 100) ?? str(s.environment, 100),
        task: str(d.task, 100),
        production: typeof d.production_environment === "boolean" ? d.production_environment : null,
        rollback: extra.rollback === true,
        version: str(extra.version, 100),
      },
      status: { id: num(s.id), state: str(s.state, 20), url: str(s.target_url, 500) ?? str(s.log_url, 500), at: str(s.created_at, 40) },
    };
  }
  if (event === "release") {
    const r = p.release ?? {};
    return { release: { id: num(r.id), tag: str(r.tag_name, 100), url: str(r.html_url, 500), at: str(r.published_at, 40) } };
  }
  // deployment_review
  const run = p.workflow_run ?? {};
  const job = p.workflow_job_run ?? {};
  return {
    review: {
      environment: str(payload.environment, 100) ?? str(job.environment, 100),
      sha: str(run.head_sha, 64),
      at: str(payload.since, 40) ?? str(job.updated_at, 40),
    },
  };
}

const isProd = (environment: string | null, flag: boolean | null) => (flag ?? false) || (environment !== null && PRODUCTION.test(environment));
const dateOf = (v: unknown, fallback: Date) => {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : fallback;
};

/**
 * base 가 head 에 들어 있는지. 강제 푸시로 커밋이 사라졌거나 공통 조상이 없으면(404·422) 들어 있지 않은 것으로 본다.
 * 다시 물어도 같은 답이라, 던지면 그 저장소의 배포 웹훅이 계속 실패한다. 그 밖의 오류는 던져 큐가 다시 시도하게 한다.
 */
async function includedIn(app: App, repo: Repo, installationId: number, base: string, head: string) {
  try {
    const status = await app.github!.compareCommits(installationId, repo.fullName, base, head);
    return status === "ahead" || status === "identical";
  } catch (error) {
    if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return false;
    throw error;
  }
}

/** head(커밋·태그)에 병합 커밋이 포함된 PR을 가진 티켓(코드·상태 정의서 15.2). */
async function ticketsIncluded(app: App, repo: Repo, installationId: number, head: string) {
  const rows = await app.db
    .select({ ticketId: githubTransfers.ticketId, sha: pullRequestLinks.mergeCommitSha })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .where(
      and(
        eq(githubTransfers.repositoryId, repo.id),
        eq(githubTransfers.status, "linked"),
        eq(pullRequestLinks.state, "merged"),
        isNull(pullRequestLinks.excludedAt),
        isNotNull(pullRequestLinks.mergeCommitSha),
      ),
    );
  const found = new Set<number>();
  if (!rows.length) return [];
  // 이 저장소의 직전 배포 기록 커밋이 이번 head 에 들어 있으면, 그 기록에 연결된 티켓은 병합 커밋도 들어 있다.
  // 그 티켓은 다시 묻지 않는다(코드·상태 정의서 15.2). 병합 PR이 쌓여도 배포 한 번의 GitHub 호출은 직전 배포 뒤의 PR 수에 머문다.
  const [previous] = await app.db
    .select({ id: deploymentRecords.id, sha: deploymentRecords.commitSha })
    .from(deploymentRecords)
    .where(and(eq(deploymentRecords.repositoryId, repo.id), isNotNull(deploymentRecords.commitSha)))
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id))
    .limit(1);
  if (previous?.sha) {
    if (await includedIn(app, repo, installationId, previous.sha, head)) {
      const linked = await app.db.select({ ticketId: deploymentTicketLinks.ticketId }).from(deploymentTicketLinks).where(eq(deploymentTicketLinks.deploymentRecordId, previous.id));
      const candidates = new Set(rows.map((row) => row.ticketId));
      // 제외된 PR이 있는 티켓은 그 PR 때문에 연결됐을 수 있다. 남은 PR로 다시 묻는다.
      const excluded = await app.db
        .select({ ticketId: githubTransfers.ticketId })
        .from(pullRequestLinks)
        .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
        .where(and(eq(githubTransfers.repositoryId, repo.id), isNotNull(pullRequestLinks.excludedAt)));
      for (const { ticketId } of excluded) candidates.delete(ticketId);
      for (const { ticketId } of linked) if (candidates.has(ticketId)) found.add(ticketId);
    }
  }
  for (const row of rows) {
    if (found.has(row.ticketId)) continue;
    if (await includedIn(app, repo, installationId, row.sha!, head)) found.add(row.ticketId);
  }
  return [...found];
}

type NewRecord = {
  externalId: string;
  kind: DeploymentKind;
  result: DeploymentResult;
  githubDeploymentId?: number | null;
  deploymentRef?: string | null;
  releaseVersion?: string | null;
  environment?: string | null;
  isProduction?: boolean;
  commitSha?: string | null;
  url?: string | null;
  occurredAt: Date;
};

async function existing(db: Db, repo: Repo, externalId: string) {
  const [row] = await db.select({ id: deploymentRecords.id }).from(deploymentRecords).where(and(eq(deploymentRecords.repositoryId, repo.id), eq(deploymentRecords.externalId, externalId)));
  return !!row;
}

/** 롤백 성공: 같은 저장소·환경의 앞선 최근 성공 배포를 롤백됨으로 표시하고 연결 티켓에 이력을 남긴다. */
async function applyRollback(tx: Db, rollback: Record_) {
  const [target] = await tx
    .select()
    .from(deploymentRecords)
    .where(
      and(
        eq(deploymentRecords.repositoryId, rollback.repositoryId),
        eq(deploymentRecords.kind, "deployment"),
        eq(deploymentRecords.result, "success"),
        rollback.environment ? eq(deploymentRecords.environment, rollback.environment) : isNull(deploymentRecords.environment),
        isNull(deploymentRecords.rolledBackAt),
        lt(deploymentRecords.occurredAt, rollback.occurredAt),
      ),
    )
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id))
    .limit(1)
    .for("update");
  if (!target) return;
  await tx.update(deploymentRecords).set({ rolledBackAt: rollback.occurredAt, rolledBackById: rollback.id }).where(eq(deploymentRecords.id, target.id));
  const linked = await tx.select({ ticketId: deploymentTicketLinks.ticketId }).from(deploymentTicketLinks).where(eq(deploymentTicketLinks.deploymentRecordId, target.id));
  for (const { ticketId } of linked) {
    await tx.insert(ticketEvents).values({
      ticketId,
      kind: "deployment_rolled_back",
      isPublic: false,
      detail: { deploymentId: target.publicId, version: target.releaseVersion, environment: target.environment, rollbackId: rollback.publicId },
    });
    await tx.update(tickets).set({ version: sql`${tickets.version} + 1`, updatedAt: sql`now()` }).where(eq(tickets.id, ticketId));
  }
}

async function saveRecord(app: App, repo: Repo, values: NewRecord, ticketIds: number[]) {
  await app.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(deploymentRecords)
      .values({ repositoryId: repo.id, isProduction: false, ...values })
      .onConflictDoNothing()
      .returning();
    if (!row) return;
    if (ticketIds.length) await tx.insert(deploymentTicketLinks).values(ticketIds.map((ticketId) => ({ deploymentRecordId: row.id, ticketId }))).onConflictDoNothing();
    if (row.kind === "rollback" && row.result === "success") await applyRollback(tx, row);
    await notifyOwners(app, tx, repo, row);
  });
}

/**
 * 저장소 담당자 알림(코드·상태 정의서 19.6): 운영 배포·롤백의 성공과 실패. 테스트 환경과 릴리스·승인 기록은 보내지 않는다.
 * 기록이 새로 생길 때만 부르므로 웹훅이 다시 와도 한 번이다.
 */
async function notifyOwners(app: App, tx: Db, repo: Repo, row: Record_) {
  if (!row.isProduction || (row.kind !== "deployment" && row.kind !== "rollback")) return;
  await notifyChannels(app, tx, repo, row);
  const owners = await repoOwners(tx, repo.id);
  if (!owners.length) return;
  // 받는 사람마다 처음 찾은 연결의 프로젝트·이름표로 보낸다. 같은 연결끼리 묶어 한 번에 보낸다.
  const groups = new Map<string, typeof owners>();
  for (const owner of owners) {
    const key = `${owner.project.id}:${owner.label}`;
    groups.set(key, [...(groups.get(key) ?? []), owner]);
  }
  for (const group of groups.values()) {
    const { project, label } = group[0];
    await notify(app, tx, {
      kind: "repository_deployment",
      organizationId: repo.organizationId,
      userIds: group.map((o) => o.userId),
      detail: {
        projectId: project.id,
        projectName: project.name,
        repositoryId: repo.publicId,
        label,
        fullName: repo.fullName,
        deploymentId: row.publicId,
        environment: row.environment,
        version: row.releaseVersion,
        result: row.result,
        kind: row.kind,
      },
    });
  }
}

/**
 * 외부 알림 채널(코드·상태 정의서 20.3): 저장소 담당자가 없어도 보낸다. 기록마다 채널에 한 번이다.
 * 프로젝트로 거르는 채널은 그 저장소를 쓰는 프로젝트일 때만 받는다.
 */
async function notifyChannels(app: App, tx: Db, repo: Repo, row: Record_) {
  const links = await tx
    .select({ projectId: projects.id, projectPublicId: projects.publicId, projectName: projects.name, label: projectRepositories.label })
    .from(projectRepositories)
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .where(and(eq(projectRepositories.repositoryId, repo.id), isNull(projectRepositories.removedAt)))
    .orderBy(asc(projectRepositories.id));
  if (!links.length) return;
  await dispatchChannels(app, tx, {
    kind: "repository_deployment",
    organizationId: repo.organizationId,
    projectIds: links.map((l) => l.projectId),
    projectPaths: Object.fromEntries(links.map((link) => [link.projectId, `/ops/projects/${link.projectPublicId}/repositories/${repo.publicId}?tab=deployments`])),
    dedupeKey: `repository_deployment:${row.publicId}`,
    detail: {
      projectId: links[0].projectPublicId,
      projectName: links[0].projectName,
      label: links[0].label,
      fullName: repo.fullName,
      environment: row.environment,
      version: row.releaseVersion,
      result: row.result,
      kind: row.kind,
    },
  });
}

/** 워커: 배포 계열 웹훅 하나를 처리한다. 반환값은 처리 결과. */
export async function handleDeploymentEvent(
  app: App,
  installation: typeof githubInstallations.$inferSelect,
  repo: Repo,
  delivery: { deliveryId: string; event: string; action: string | null; subject: unknown; receivedAt?: Date },
): Promise<"processed" | "ignored"> {
  if (!repo.allowed || !repo.accessible) return "ignored";
  const now = app.now();
  const s = delivery.subject as Record<string, Record<string, unknown>>;
  const installationId = installation.installationId;

  if (delivery.event === "check_run") {
    const c = s.checkRun ?? {};
    if (typeof c.id !== "number" || !c.headSha || !c.name) return "ignored";
    const status = (["queued", "in_progress", "completed"] as const).find((x) => x === c.status) ?? "queued";
    const eventAt = dateOf(c.at, now);
    const values = {
      repositoryId: repo.id,
      checkRunId: c.id,
      headSha: String(c.headSha),
      name: String(c.name),
      status,
      conclusion: (c.conclusion as string | null) ?? null,
      url: (c.url as string | null) ?? null,
      prNumbers: (c.prNumbers as number[]) ?? [],
      eventAt,
      updatedAt: now,
    };
    // 늦게 온 오래된 이벤트는 반영하지 않는다(현재 값이 이긴다).
    await app.db
      .insert(checkRuns)
      .values(values)
      .onConflictDoUpdate({
        target: [checkRuns.repositoryId, checkRuns.checkRunId],
        set: { status: values.status, conclusion: values.conclusion, url: values.url, prNumbers: values.prNumbers, headSha: values.headSha, eventAt, updatedAt: now },
        setWhere: sql`excluded.event_at >= ${checkRuns.eventAt}`,
      });
    return "processed";
  }

  if (delivery.event === "deployment_status") {
    const d = s.deployment ?? {};
    const st = s.status ?? {};
    const state = String(st.state ?? "");
    const result = state === "success" ? "success" : state === "failure" || state === "error" ? "failure" : null;
    if (!result || typeof st.id !== "number") return "ignored";
    const externalId = `deployment_status:${st.id}`;
    if (await existing(app.db, repo, externalId)) return "processed";
    const environment = (d.environment as string | null) ?? null;
    const rollback = d.rollback === true || (typeof d.task === "string" && d.task.toLowerCase().startsWith("rollback"));
    const sha = (d.sha as string | null) ?? null;
    const ticketIds = sha ? await ticketsIncluded(app, repo, installationId, sha) : [];
    await saveRecord(
      app,
      repo,
      {
        externalId,
        kind: rollback ? "rollback" : "deployment",
        result,
        githubDeploymentId: (d.id as number | null) ?? null,
        deploymentRef: str(d.ref, 255),
        releaseVersion: str(d.version, 100) ?? str(d.ref, 100),
        environment,
        isProduction: isProd(environment, (d.production as boolean | null) ?? null),
        commitSha: sha,
        url: (st.url as string | null) ?? null,
        occurredAt: dateOf(st.at, now),
      },
      ticketIds,
    );
    return "processed";
  }

  if (delivery.event === "release") {
    const r = s.release ?? {};
    if (delivery.action !== "published" || typeof r.id !== "number" || !r.tag) return "ignored";
    const externalId = `release:${r.id}`;
    if (await existing(app.db, repo, externalId)) return "processed";
    const ticketIds = await ticketsIncluded(app, repo, installationId, String(r.tag));
    await saveRecord(app, repo, { externalId, kind: "release", result: "published", releaseVersion: String(r.tag), url: (r.url as string | null) ?? null, occurredAt: dateOf(r.at, now) }, ticketIds);
    return "processed";
  }

  if (delivery.event === "deployment_review") {
    const v = s.review ?? {};
    if (delivery.action !== "approved" && delivery.action !== "rejected") return "ignored";
    const externalId = `approval:${delivery.deliveryId}`.slice(0, 100);
    if (await existing(app.db, repo, externalId)) return "processed";
    const environment = (v.environment as string | null) ?? null;
    const sha = (v.sha as string | null) ?? null;
    const ticketIds = sha ? await ticketsIncluded(app, repo, installationId, sha) : [];
    await saveRecord(
      app,
      repo,
      { externalId, kind: "approval", result: delivery.action, environment, isProduction: isProd(environment, null), commitSha: sha, occurredAt: dateOf(v.at, now) },
      ticketIds,
    );
    return "processed";
  }
  return "ignored";
}

/** CI 검사 기록의 보존 기간(물리 설계 5.2). 지난 기록은 정리 작업이 지운다. */
export const CHECK_RUN_RETENTION_DAYS = 90;

/** 정리 작업: 보존 기간이 지난 CI 검사 기록. */
export async function cleanupCheckRuns(db: Db, now = new Date()) {
  await db.delete(checkRuns).where(lt(checkRuns.eventAt, new Date(now.getTime() - CHECK_RUN_RETENTION_DAYS * 86_400_000)));
}

// ── GitHub Project 등록 ─────────────────────────────────────────

/** 이관이 연결되면 부른다. 프로젝트에 GitHub Project가 지정돼 있으면 등록 작업을 넣는다(이관·Project마다 한 번). */
export async function enqueueProjectItem(app: App, tx: Db, transferId: number, retryFailed = false) {
  const [row] = await tx
    .select({ githubProjectId: projects.githubProjectId })
    .from(githubTransfers)
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(and(eq(githubTransfers.id, transferId), eq(githubTransfers.status, "linked")));
  if (!row?.githubProjectId) return false;
  let [item] = await tx.insert(projectItems).values({ transferId, githubProjectId: row.githubProjectId }).onConflictDoNothing().returning();
  if (!item && retryFailed) {
    [item] = await tx
      .update(projectItems)
      .set({ status: "queued", attempts: 0, errorMessage: null, updatedAt: app.now() })
      .where(and(eq(projectItems.transferId, transferId), eq(projectItems.githubProjectId, row.githubProjectId), eq(projectItems.status, "failed")))
      .returning();
  }
  if (!item) return false;
  await app.queue.send(tx, GITHUB_PROJECT_ITEM_QUEUE, { itemId: item.id });
  return true;
}

/** 워커: Project 등록. 일시 오류는 큐가 다시 시도하게 던진다. */
export async function processProjectItem(app: App, itemId: number) {
  const [found] = await app.db
    .select({ item: projectItems, transfer: githubTransfers, repo: githubRepositories, installation: githubInstallations })
    .from(projectItems)
    .innerJoin(githubTransfers, eq(githubTransfers.id, projectItems.transferId))
    .innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(eq(projectItems.id, itemId));
  if (!found || found.item.status !== "queued") return "skipped" as const;
  const { item, transfer, repo, installation } = found;
  const fail = (message: string) =>
    app.db.update(projectItems).set({ status: "failed", attempts: item.attempts + 1, errorMessage: message.slice(0, 500), updatedAt: app.now() }).where(eq(projectItems.id, item.id));
  if (!app.github || installation.status !== "active" || !repo.allowed || !repo.accessible || transfer.status !== "linked" || !transfer.issueNumber) {
    await fail("저장소를 쓸 수 없거나 이관이 연결돼 있지 않습니다.");
    return "failed" as const;
  }
  try {
    const projectItemId = await app.github.addProjectItem(installation.installationId, item.githubProjectId, repo.fullName, transfer.issueNumber);
    await app.db
      .update(projectItems)
      .set({ status: "registered", itemId: projectItemId.slice(0, 100), attempts: item.attempts + 1, errorMessage: null, registeredAt: app.now(), updatedAt: app.now() })
      .where(eq(projectItems.id, item.id));
    return "registered" as const;
  } catch (error) {
    const gerror = error instanceof GitHubError ? error : new GitHubError("unknown", "처리 중 오류");
    if (gerror.kind === "temporary" && item.attempts + 1 < MAX_ATTEMPTS) {
      await app.db.update(projectItems).set({ attempts: item.attempts + 1, errorMessage: gerror.message.slice(0, 500), updatedAt: app.now() }).where(eq(projectItems.id, item.id));
      throw gerror;
    }
    await fail(gerror.message);
    return "failed" as const;
  }
}

// ── 조회 ────────────────────────────────────────────────────────

export function recordView(r: Record_) {
  return {
    id: r.publicId,
    kind: r.kind,
    environment: r.environment,
    isProduction: r.isProduction,
    result: r.result,
    version: r.releaseVersion,
    commitSha: r.commitSha,
    url: r.url,
    occurredAt: iso(r.occurredAt),
    rolledBackAt: iso(r.rolledBackAt),
  };
}

/** 담당자 티켓 상세의 개발 이벤트(API 명세 19.2). 조회 범위 확인은 부르는 쪽이 한다. */
export async function developmentEvents(app: App, ticket: typeof tickets.$inferSelect) {
  const transfers = await app.db.select().from(githubTransfers).where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.status, "linked")));
  const items = transfers.length
    ? await app.db.select().from(projectItems).where(inArray(projectItems.transferId, transfers.map((t) => t.id))).orderBy(projectItems.id)
    : [];
  const checks = [];
  for (const transfer of transfers) {
    const prs = await app.db.select({ prNumber: pullRequestLinks.prNumber }).from(pullRequestLinks).where(eq(pullRequestLinks.transferId, transfer.id));
    if (!prs.length) continue;
    // 그 PR에 걸린 검사만 읽는다. 저장소의 검사 기록 전체를 읽지 않는다.
    const runs = await app.db
      .select()
      .from(checkRuns)
      .where(and(eq(checkRuns.repositoryId, transfer.repositoryId), or(...prs.map(({ prNumber }) => sql`${checkRuns.prNumbers} @> ${JSON.stringify([prNumber])}::jsonb`))))
      .orderBy(desc(checkRuns.eventAt), desc(checkRuns.id));
    for (const { prNumber } of prs) {
      const seen = new Set<string>();
      for (const run of runs) {
        if (!run.prNumbers.includes(prNumber) || seen.has(run.name)) continue;
        seen.add(run.name);
        checks.push({ prNumber, name: run.name, status: run.status, conclusion: run.conclusion, url: run.url, eventAt: iso(run.eventAt) });
      }
    }
  }
  const records = await app.db
    .select({ record: deploymentRecords })
    .from(deploymentTicketLinks)
    .innerJoin(deploymentRecords, eq(deploymentRecords.id, deploymentTicketLinks.deploymentRecordId))
    .where(eq(deploymentTicketLinks.ticketId, ticket.id))
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id));
  return {
    projectItems: items.map((i) => ({ githubProjectId: i.githubProjectId, status: i.status, registeredAt: iso(i.registeredAt), error: i.errorMessage })),
    checks,
    records: records.map(({ record }) => recordView(record)),
  };
}
