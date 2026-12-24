import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { changeSetRefs, deploymentRecords, deployVerifications, githubRepositories, githubTransfers, pullRequestLinks, qaResults, ticketEvents, tickets, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { bodyText, text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { bumpChangeSet, changeSetOf, labelsOf, latestQaOf, readinessOf, resolutionPath, usableRepo } from "./development";
import { iso } from "./paging";
import { findVisible } from "./tickets";

/** QA·운영 반영 확인(API 명세 15장, 코드·상태 정의서 11장). 세션 전용이다. */

const NO_ID = "00000000-0000-0000-0000-000000000000";
const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v), "http 또는 https 주소");

export const changeSetInput = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("add_reference"),
    changeSetVersion: z.number().int().min(0),
    kind: z.enum(["commit", "release"]),
    reference: text(200),
    reason: text(500),
    repositoryId: uuid.optional(),
  }),
  z.strictObject({
    action: z.literal("exclude_pull_request"),
    changeSetVersion: z.number().int().min(0),
    prNumber: z.number().int().min(1),
    reason: text(500),
    repositoryId: uuid.optional(),
  }),
]);
export const qaInput = z.strictObject({
  changeSetVersion: z.number().int().min(0),
  result: z.enum(["passed", "failed"]),
  note: bodyText(2000),
  evidenceUrl: httpUrl.optional(),
});
const manualDeploy = z.strictObject({
  qaResultId: uuid,
  verifiedAt: z.iso.datetime({ offset: true }),
  versionRef: text(100),
  result: z.enum(["success", "failed"]),
  evidence: text(500),
  reason: text(500),
  repositoryId: uuid.optional(),
});
/** 배포 기록을 근거로 한 확인(API 명세 19.3). */
const recordDeploy = z.strictObject({ qaResultId: uuid, deploymentId: uuid, reason: text(500) });
export const deployInput = z.union([recordDeploy, manualDeploy]);

type Ticket = typeof tickets.$inferSelect;

async function staffTicket(app: App, actor: Actor, publicId: string, db: Db = app.db, lock = false) {
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
  return findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(publicId).data ?? NO_ID), db, lock);
}

const nameOf = async (db: Db, id: number) => (await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? "";

async function qaView(app: App, ticket: Ticket, qa: typeof qaResults.$inferSelect) {
  return {
    id: qa.publicId,
    result: qa.result,
    changeSetVersion: qa.changeSetVersion,
    changeSet: qa.changeSet,
    note: qa.note,
    evidenceUrl: qa.evidenceUrl,
    recordedBy: { name: await nameOf(app.db, qa.recordedBy) },
    recordedAt: iso(qa.recordedAt),
    current: qa.changeSetVersion === ticket.changeSetVersion,
  };
}

async function verificationView(app: App, row: typeof deployVerifications.$inferSelect, qaPublicId: string, projectId: number | null) {
  const [record] = row.deploymentRecordId ? await app.db.select().from(deploymentRecords).where(eq(deploymentRecords.id, row.deploymentRecordId)) : [];
  const repo = (await labelsOf(app.db, projectId, [row.repositoryId])).get(row.repositoryId)!;
  return {
    repository: { id: repo.id, label: repo.label, fullName: repo.fullName },
    deployment: record ? { id: record.publicId } : null,
    rolledBack: !!record?.rolledBackAt,
    id: row.publicId,
    qaResultId: qaPublicId,
    source: row.source,
    versionRef: row.versionRef,
    verifiedAt: iso(row.verifiedAt),
    result: row.result,
    evidence: row.evidence,
    reason: row.reason,
    recordedBy: { name: await nameOf(app.db, row.recordedBy) },
    createdAt: iso(row.createdAt),
  };
}

export async function getChangeSet(app: App, actor: Actor, ticketPublicId: string) {
  const ticket = await staffTicket(app, actor, ticketPublicId);
  return changeSetView(app, actor, ticket);
}

async function changeSetView(app: App, actor: Actor, ticket: Ticket) {
  const path = await resolutionPath(app.db, ticket.id);
  const set = await changeSetOf(app.db, ticket.id);
  const ready = await readinessOf(app.db, ticket);
  const labels = await labelsOf(app.db, ticket.projectId, [...set.pulls.map((p) => p.repositoryId), ...set.refs.map((r) => r.ref.repositoryId)]);
  const repoOf = (id: number) => {
    const r = labels.get(id)!;
    return { id: r.id, label: r.label, fullName: r.fullName };
  };
  const code = path === "code_change";
  const open = ticket.status !== "closed" && ticket.status !== "resolved";
  const can: string[] = [];
  if (code && open) {
    can.push("add_reference");
    if (actor.role === "admin" && set.pulls.some((p) => !p.pull.excludedAt)) can.push("exclude_pull_request");
    if (set.items > 0) can.push("record_qa");
    if (ready.qa && ready.latestQa!.recordedBy !== actor.userId) can.push("verify_deploy");
    // 배포 기록 근거는 QA 기록자 본인도 남길 수 있다(코드·상태 정의서 15.5).
    if (ready.qa && ticket.projectId) can.push("verify_deploy_record");
  }
  return {
    resolutionPath: path,
    version: ticket.changeSetVersion,
    pullRequests: set.pulls.map(({ pull, repositoryId, excludedByName }) => ({
      repository: repoOf(repositoryId),
      number: pull.prNumber,
      title: pull.title,
      url: pull.url,
      mergedAt: iso(pull.mergedAt),
      mergeCommitSha: pull.mergeCommitSha,
      excluded: pull.excludedAt ? { at: iso(pull.excludedAt), by: { name: excludedByName ?? "" }, reason: pull.excludeReason } : null,
    })),
    refs: set.refs.map(({ ref, addedByName }) => ({ repository: repoOf(ref.repositoryId), id: ref.publicId, kind: ref.kind, reference: ref.reference, reason: ref.reason, addedBy: { name: addedByName }, createdAt: iso(ref.createdAt) })),
    items: set.items,
    qa: ready.latestQa ? await qaView(app, ticket, ready.latestQa) : null,
    verification: ready.verification && ready.latestQa ? await verificationView(app, ready.verification, ready.latestQa.publicId, ticket.projectId) : null,
    repositories: await Promise.all(
      ready.repositories.map(async (r) => ({
        id: r.id,
        label: r.label,
        fullName: r.fullName,
        verification: r.verification && ready.latestQa ? await verificationView(app, r.verification, ready.latestQa.publicId, ticket.projectId) : null,
        deployed: r.deployed,
      })),
    ),
    ready: { qa: ready.qa, deploy: ready.deploy },
    can,
  };
}

/**
 * 저장소 고르기(코드·상태 정의서 19.4): 입력이 있으면 후보 가운데 그 저장소, 없으면 후보가 하나일 때 그것.
 * 후보에 없으면 NOT_ALLOWED, 여럿인데 비우면 REQUIRED.
 */
function pick<T>(candidates: T[], repositoryPublicId: string | undefined, idOf: (c: T) => string): T {
  if (repositoryPublicId) {
    const found = candidates.find((c) => idOf(c) === repositoryPublicId);
    if (!found) throw invalid("repositoryId", "NOT_ALLOWED");
    return found;
  }
  if (candidates.length === 1) return candidates[0];
  throw invalid("repositoryId", candidates.length ? "REQUIRED" : "NOT_ALLOWED");
}

/** 코드 변경 경로이고 열린 티켓만 기록할 수 있다. */
async function codeTicket(tx: Db, ticket: Ticket) {
  if (ticket.status === "closed" || ticket.status === "resolved") throw fail("INVALID_TRANSITION");
  if ((await resolutionPath(tx, ticket.id)) !== "code_change") throw fail("INVALID_TRANSITION");
}

export async function changeChangeSet(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof changeSetInput>, requestId: string) {
  await app.db.transaction(async (tx) => {
    const ticket = await staffTicket(app, actor, ticketPublicId, tx, true);
    await codeTicket(tx, ticket);
    if (ticket.changeSetVersion !== input.changeSetVersion) throw fail("VERSION_CONFLICT");
    if (input.action === "add_reference") {
      const reference = input.kind === "commit" ? input.reference.toLowerCase() : input.reference;
      if (input.kind === "commit" && !/^[0-9a-f]{7,40}$/.test(reference)) throw invalid("reference", "INVALID_FORMAT");
      // 참조의 저장소: 티켓의 연결 이관 저장소. 하나면 비워도 그 저장소다(코드·상태 정의서 19.4).
      const linked = await tx
        .selectDistinct({ id: githubRepositories.id, publicId: githubRepositories.publicId, fullName: githubRepositories.fullName })
        .from(githubTransfers)
        .innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
        .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.status, "linked")));
      const repo = pick(linked, input.repositoryId, (r) => r.publicId);
      await tx.insert(changeSetRefs).values({ ticketId: ticket.id, kind: input.kind, reference, reason: input.reason, addedBy: actor.userId, repositoryId: repo.id });
      await bumpChangeSet(tx, ticket.id, actor.userId, "ref_added", { kind: input.kind, reference, repository: repo.fullName });
      await audit(tx, { actor, requestId }, { action: "ticket.change_set_ref_added", targetType: "ticket", targetId: ticket.publicId, reason: input.reason, after: { kind: input.kind, reference, repository: repo.fullName } });
      return;
    }
    // 병합 PR 제외: 관리자만, 사유 필수. QA와 운영 확인을 다시 요구한다(FSD §8 통제).
    if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
    // PR 번호는 저장소 안에서만 유일하다. 같은 번호가 여러 저장소에 있으면 저장소를 골라야 한다(19.4).
    const rows = await tx
      .select({ pull: pullRequestLinks, publicId: githubRepositories.publicId, fullName: githubRepositories.fullName })
      .from(pullRequestLinks)
      .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
      .innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
      .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.status, "linked"), eq(pullRequestLinks.prNumber, input.prNumber), eq(pullRequestLinks.state, "merged")));
    if (!rows.length) throw invalid("prNumber", "NOT_ALLOWED");
    const row = pick(rows, input.repositoryId, (r) => r.publicId);
    if (row.pull.excludedAt) throw invalid("prNumber", "NOT_ALLOWED");
    await tx.update(pullRequestLinks).set({ excludedAt: app.now(), excludedBy: actor.userId, excludeReason: input.reason }).where(eq(pullRequestLinks.id, row.pull.id));
    await bumpChangeSet(tx, ticket.id, actor.userId, "excluded", { prNumber: input.prNumber, repository: row.fullName });
    await audit(tx, { actor, requestId }, { action: "ticket.pull_request_excluded", targetType: "ticket", targetId: ticket.publicId, reason: input.reason, after: { prNumber: input.prNumber, repository: row.fullName } });
  });
  return getChangeSet(app, actor, ticketPublicId);
}

export async function recordQa(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof qaInput>, requestId: string) {
  const result = await app.db.transaction(async (tx) => {
    const ticket = await staffTicket(app, actor, ticketPublicId, tx, true);
    await codeTicket(tx, ticket);
    if (ticket.changeSetVersion !== input.changeSetVersion) throw fail("VERSION_CONFLICT");
    const set = await changeSetOf(tx, ticket.id);
    if (set.items === 0) throw invalid("changeSetVersion", "NOT_ALLOWED");
    const [qa] = await tx
      .insert(qaResults)
      .values({
        ticketId: ticket.id,
        changeSetVersion: ticket.changeSetVersion,
        changeSet: set.snapshot,
        result: input.result,
        note: input.note,
        evidenceUrl: input.evidenceUrl ?? null,
        recordedBy: actor.userId,
        recordedAt: app.now(),
      })
      .returning();
    await tx.insert(ticketEvents).values({ ticketId: ticket.id, kind: "qa_recorded", isPublic: false, actorUserId: actor.userId, detail: { qaResultId: qa.publicId, result: qa.result, version: qa.changeSetVersion } });
    await audit(tx, { actor, requestId }, { action: "ticket.qa_recorded", targetType: "ticket", targetId: ticket.publicId, after: { result: qa.result, changeSetVersion: qa.changeSetVersion } });
    return { ticket, qa };
  });
  return qaView(app, result.ticket, result.qa);
}

/**
 * 배포 근거(코드·상태 정의서 15.5): 운영·성공·롤백되지 않은 기록이고, 변경 집합의 PR 병합 커밋이 모두 그 배포 커밋에 포함돼야 한다.
 */
async function checkDeployment(app: App, tx: Db, ticket: Ticket, qa: typeof qaResults.$inferSelect, deploymentPublicId: string, compared: Map<string, string>) {
  const { record, included } = await deploymentTarget(app, tx, ticket, deploymentPublicId);
  if (!record || !included) throw invalid("deploymentId", "NOT_ALLOWED");
  if (record.occurredAt < qa.recordedAt) throw invalid("deploymentId", "NOT_ALLOWED");
  for (const sha of included) {
    const status = compared.get(`${record.commitSha}:${sha}`);
    // 미리 물어본 뒤에 PR 구성이 바뀌었다. 다시 보내면 새 구성으로 확인한다.
    if (status === undefined) throw fail("VERSION_CONFLICT");
    if (status !== "ahead" && status !== "identical") throw invalid("deploymentId", "NOT_ALLOWED");
  }
  return record;
}

/** 배포 기록과, 그 배포에 들어 있어야 하는 병합 커밋. 근거로 쓸 수 없으면 included 가 null 이다. */
async function deploymentTarget(app: App, db: Db, ticket: Ticket, deploymentPublicId: string) {
  const [record] = await db.select().from(deploymentRecords).where(eq(deploymentRecords.publicId, deploymentPublicId));
  if (!record || record.kind !== "deployment" || record.result !== "success" || !record.isProduction || record.rolledBackAt || !record.commitSha) {
    return { record: null, usable: null, included: null };
  }
  const usable = await usableRepo(db, record.repositoryId);
  if (!usable || !app.github || usable.installation.organizationId !== ticket.organizationId) return { record: null, usable: null, included: null };
  // 그 저장소의 제외되지 않은 병합 PR 커밋이 모두 포함돼야 한다(코드·상태 정의서 19.4). PR이 없는 저장소는 수동으로 확인한다.
  const pulls = await db
    .select({ sha: pullRequestLinks.mergeCommitSha, excludedAt: pullRequestLinks.excludedAt })
    .from(pullRequestLinks)
    .innerJoin(githubTransfers, eq(githubTransfers.id, pullRequestLinks.transferId))
    .where(and(eq(githubTransfers.ticketId, ticket.id), eq(githubTransfers.status, "linked"), eq(githubTransfers.repositoryId, record.repositoryId), eq(pullRequestLinks.state, "merged")));
  const included = pulls.filter((p) => !p.excludedAt);
  if (!included.length || included.some((p) => !p.sha)) return { record, usable, included: null };
  return { record, usable, included: included.map((p) => p.sha!) };
}

/**
 * 배포 커밋이 병합 커밋을 포함하는지 GitHub 에 미리 물어 둔다. 티켓 행을 잠근 채 GitHub 응답을 기다리지 않으려고 트랜잭션 밖에서 부른다.
 * 근거로 쓸 수 없는 배포는 빈 결과를 주고, 판정과 오류는 잠금 아래의 checkDeployment 가 한다.
 */
async function compareDeployment(app: App, actor: Actor, ticketPublicId: string, deploymentPublicId: string) {
  const compared = new Map<string, string>();
  const ticket = await staffTicket(app, actor, ticketPublicId);
  const { record, usable, included } = await deploymentTarget(app, app.db, ticket, deploymentPublicId);
  if (!record || !usable || !included) return compared;
  for (const sha of included) {
    compared.set(`${record.commitSha}:${sha}`, await app.github!.compareCommits(usable.installation.installationId, usable.repo.fullName, sha, record.commitSha!));
  }
  return compared;
}

export async function verifyDeploy(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof deployInput>, requestId: string) {
  const compared = "deploymentId" in input ? await compareDeployment(app, actor, ticketPublicId, input.deploymentId) : new Map<string, string>();
  const result = await app.db.transaction(async (tx) => {
    const ticket = await staffTicket(app, actor, ticketPublicId, tx, true);
    await codeTicket(tx, ticket);
    const latest = await latestQaOf(tx, ticket.id);
    // 최신 QA 통과 하나를 가리켜야 한다(FSD §4 변경 집합).
    if (!latest || latest.publicId !== input.qaResultId || latest.result !== "passed" || latest.changeSetVersion !== ticket.changeSetVersion) {
      throw invalid("qaResultId", "NOT_ALLOWED");
    }
    const { repositoryIds } = await changeSetOf(tx, ticket.id);
    let values: typeof deployVerifications.$inferInsert;
    if ("deploymentId" in input) {
      const record = await checkDeployment(app, tx, ticket, latest, input.deploymentId, compared);
      if (!repositoryIds.includes(record.repositoryId)) throw invalid("deploymentId", "NOT_ALLOWED");
      values = {
        repositoryId: record.repositoryId,
        ticketId: ticket.id,
        qaResultId: latest.id,
        source: "deployment",
        deploymentRecordId: record.id,
        versionRef: (record.releaseVersion ?? record.commitSha ?? record.publicId).slice(0, 100),
        verifiedAt: record.occurredAt,
        result: "success",
        evidence: (record.url ?? `deployment:${record.publicId}`).slice(0, 500),
        reason: input.reason,
        recordedBy: actor.userId,
        createdAt: app.now(),
      };
    } else {
      // 수동 입력은 QA를 기록한 사람이 아닌 다른 사람이 한다(FSD §8 통제).
      if (latest.recordedBy === actor.userId) throw invalid("recordedBy", "NOT_ALLOWED");
      const verifiedAt = new Date(input.verifiedAt);
      if (verifiedAt < latest.recordedAt || verifiedAt > app.now()) throw invalid("verifiedAt", "NOT_ALLOWED");
      const labels = await labelsOf(tx, ticket.projectId, repositoryIds);
      const repositoryId = pick(repositoryIds, input.repositoryId, (id) => labels.get(id)!.id);
      values = {
        repositoryId,
        ticketId: ticket.id,
        qaResultId: latest.id,
        source: "manual",
        versionRef: input.versionRef,
        verifiedAt,
        result: input.result,
        evidence: input.evidence,
        reason: input.reason,
        recordedBy: actor.userId,
        createdAt: app.now(),
      };
    }
    const [row] = await tx.insert(deployVerifications).values(values).returning();
    const [repo] = await tx.select({ fullName: githubRepositories.fullName }).from(githubRepositories).where(eq(githubRepositories.id, row.repositoryId));
    await tx.insert(ticketEvents).values({
      ticketId: ticket.id,
      kind: "deploy_verified",
      isPublic: false,
      actorUserId: actor.userId,
      detail: { verificationId: row.publicId, result: row.result, versionRef: row.versionRef, repository: repo.fullName },
    });
    await audit(tx, { actor, requestId }, { action: "ticket.deploy_verified", targetType: "ticket", targetId: ticket.publicId, reason: input.reason, after: { result: row.result, versionRef: row.versionRef, evidence: row.evidence, repository: repo.fullName } });
    return { row, qa: latest, ticket };
  });
  return verificationView(app, result.row, result.qa.publicId, result.ticket.projectId);
}

