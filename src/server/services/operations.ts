import { and, count, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import {
  githubInstallations,
  githubRepositories,
  githubTransfers,
  mailDeliveries,
  projectRepositories,
  projects,
  tickets,
  triageRuns,
  webhookDeliveries,
  workerHeartbeats,
} from "../db/schema";
import { fail } from "../http/errors";
import { uuid } from "../http/input";
import { WORKER_STALE_MS } from "../health";
import { audit } from "./audit";
import { channelHealth } from "./channels";
import { heldInbound } from "./inbound-mail";
import { iso } from "./paging";
import { ticketNumber } from "./tickets";

/** 운영 점검(API 명세 16.2, 코드·상태 정의서 12.3). 관리자 전용. 각 목록은 최근 것부터 20건. */
const ITEMS = 20;
const DAY_MS = 86_400_000;

export async function operationsOverview(app: App, actor: Actor) {
  const org = actor.organizationId;
  const now = app.now();

  const [beat] = await app.db.select().from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt)).limit(1);
  const worker = { lastSeenAt: beat ? iso(beat.lastSeenAt) : null, healthy: Boolean(beat && now.getTime() - beat.lastSeenAt.getTime() <= WORKER_STALE_MS) };

  const mailWhere = and(eq(mailDeliveries.organizationId, org), eq(mailDeliveries.status, "failed"));
  const [mailCount] = await app.db.select({ n: count() }).from(mailDeliveries).where(mailWhere);
  const mailRows = await app.db.select().from(mailDeliveries).where(mailWhere).orderBy(desc(mailDeliveries.id)).limit(ITEMS);

  const transferWhere = and(eq(tickets.organizationId, org), inArray(githubTransfers.status, ["needs_review", "not_created"]));
  const [transferCount] = await app.db.select({ n: count() }).from(githubTransfers).innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId)).where(transferWhere);
  const transferRows = await app.db
    .select({ transfer: githubTransfers, ticket: { id: tickets.publicId, number: tickets.number, title: tickets.title } })
    .from(githubTransfers)
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .where(transferWhere)
    .orderBy(desc(githubTransfers.updatedAt))
    .limit(ITEMS);

  const installations = await app.db.select().from(githubInstallations).where(eq(githubInstallations.organizationId, org));
  const installationIds = installations.map((i) => i.installationId);
  const webhookWhere = installationIds.length
    ? and(eq(webhookDeliveries.status, "failed"), inArray(webhookDeliveries.installationId, installationIds))
    : undefined;
  const [webhookCount] = webhookWhere ? await app.db.select({ n: count() }).from(webhookDeliveries).where(webhookWhere) : [{ n: 0 }];
  const webhookRows = webhookWhere ? await app.db.select().from(webhookDeliveries).where(webhookWhere).orderBy(desc(webhookDeliveries.id)).limit(ITEMS) : [];

  const [triageFailed] = await app.db
    .select({ n: count() })
    .from(triageRuns)
    .innerJoin(tickets, eq(tickets.id, triageRuns.ticketId))
    .where(and(eq(tickets.organizationId, org), eq(triageRuns.status, "failed"), gte(triageRuns.createdAt, new Date(now.getTime() - DAY_MS))));

  // 권한 문제: 프로젝트에 연결된 저장소(빠지지 않은 연결 모두)를 쓸 수 없거나 설치가 멈췄다.
  const unusable = await app.db
    .select({ project: { id: projects.publicId, name: projects.name }, repo: githubRepositories, installation: githubInstallations })
    .from(projectRepositories)
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(
      and(
        eq(projects.organizationId, org),
        isNull(projectRepositories.removedAt),
        or(eq(githubRepositories.allowed, false), eq(githubRepositories.accessible, false), inArray(githubInstallations.status, ["suspended", "removed"])),
      ),
    )
    .orderBy(projects.name);
  const permissions = [
    ...installations
      .filter((i) => i.status === "suspended")
      .map((i) => ({ kind: "installation_suspended" as const, project: null, repository: null, reason: `GitHub 설치(${i.accountLogin})가 중지됐습니다.` })),
    ...unusable.map((row) => ({
      kind: "repository_unusable" as const,
      project: row.project,
      repository: row.repo.fullName,
      reason:
        row.installation.status !== "active"
          ? "GitHub 연결이 중지되거나 끊겼습니다."
          : !row.repo.accessible
            ? "GitHub 연결로 저장소에 접근할 수 없습니다."
            : "운영 설정에서 허용하지 않은 저장소입니다.",
    })),
  ].slice(0, ITEMS);

  return {
    worker,
    channels: await channelHealth(app, org),
    mail: {
      failed: mailCount.n,
      items: mailRows.map((m) => ({ id: m.publicId, kind: m.kind, toEmail: m.toEmail, attempts: m.attempts, lastError: m.lastError, createdAt: iso(m.createdAt) })),
    },
    transfers: {
      attention: transferCount.n,
      items: transferRows.map(({ transfer, ticket }) => ({
        ticket: { id: ticket.id, number: ticketNumber(ticket.number), title: ticket.title },
        transferId: transfer.publicId,
        status: transfer.status,
        errorKind: transfer.errorKind,
        errorMessage: transfer.errorMessage,
        updatedAt: iso(transfer.updatedAt),
      })),
    },
    webhooks: {
      failed: webhookCount.n,
      items: webhookRows.map((w) => ({ deliveryId: w.deliveryId, event: w.event, action: w.action, attempts: w.attempts, error: w.errorMessage, receivedAt: iso(w.receivedAt) })),
    },
    triage: { failed24h: triageFailed.n },
    inboundMail: await heldInbound(app, org, ITEMS),
    permissions: { items: permissions },
  };
}

/** 실패한 메일을 다시 큐에 넣는다. 발송 행 변경과 큐 작업은 같은 트랜잭션이다. */
export async function retryMail(app: App, actor: Actor, publicId: string, requestId: string) {
  if (!uuid.safeParse(publicId).success) throw fail("RESOURCE_NOT_FOUND");
  return app.db.transaction(async (tx) => {
    const [delivery] = await tx
      .select()
      .from(mailDeliveries)
      .where(and(eq(mailDeliveries.publicId, publicId), eq(mailDeliveries.organizationId, actor.organizationId)))
      .for("update");
    if (!delivery) throw fail("RESOURCE_NOT_FOUND");
    if (delivery.status !== "failed") throw fail("INVALID_TRANSITION");
    await tx.update(mailDeliveries).set({ status: "queued", lastError: null, claimedAt: null }).where(eq(mailDeliveries.id, delivery.id));
    await app.queue.sendMail(tx, delivery.publicId);
    await audit(tx, { actor, requestId }, { action: "mail.retried", targetType: "organization", targetId: delivery.publicId, after: { kind: delivery.kind } });
    return { id: delivery.publicId, kind: delivery.kind, toEmail: delivery.toEmail, status: "queued" as const, attempts: delivery.attempts, lastError: null, createdAt: iso(delivery.createdAt), sentAt: null };
  });
}

