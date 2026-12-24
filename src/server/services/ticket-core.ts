import { and, asc, desc, eq, inArray, isNotNull, type SQL } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { deploymentRecords, serviceSubtypes, ticketReleaseUpdates, tickets, type TicketType } from "../db/schema";
import { fail } from "../http/errors";
import type { Db } from "./accounts";
import { securityEvent } from "./audit";
import { ticketScope } from "./scope";

// 티켓 서비스들이 함께 쓰는 가장 아래 조각. 승인·OLA·관련 티켓·양식 설정이 tickets.ts 를 거꾸로 부르지 않게 여기에 둔다.
// 이 파일은 다른 티켓 서비스(tickets, ticket-ops, approvals, relations, ola, request-config)를 import 하지 않는다.

type Ticket = typeof tickets.$inferSelect;

export type TicketFields = {
  type: TicketType;
  subtype?: string | null;
  title: string;
  body: string;
  environment?: string | null;
  reproSteps?: string | null;
  expectedResult?: string | null;
  doneCriteria?: string | null;
};

export const ALLOWED_EXTRA: Record<TicketType, (keyof TicketFields)[]> = {
  incident: [],
  bug: ["environment", "reproSteps", "expectedResult"],
  service_request: [],
  improvement: ["expectedResult", "doneCriteria"],
};

export const ticketNumber = (number: number) => `TKT-${number}`;

/** 조회 범위 안의 티켓을 찾는다. 범위 밖을 식별값으로 직접 부른 요청은 보안 이벤트로 남긴다. */
export async function findVisible(app: App, actor: Actor, where: SQL, db: Db = app.db, lock = false) {
  const select = db.select().from(tickets).where(and(where, await ticketScope(db, actor)));
  const [ticket] = lock ? await select.for("update") : await select;
  if (ticket) return ticket;
  const [hidden] = await app.db.select({ id: tickets.id }).from(tickets).where(and(where, eq(tickets.organizationId, actor.organizationId)));
  if (hidden) {
    await securityEvent(app.db, {
      kind: "out_of_scope_access",
      organizationId: actor.organizationId,
      userId: actor.userId,
      apiTokenId: actor.token?.id ?? null,
      detail: { target: "ticket" },
    });
  }
  throw fail("RESOURCE_NOT_FOUND");
}

export const isOwner = (actor: Actor, ticket: Ticket) => actor.role === "admin" || (actor.role === "agent" && ticket.assigneeUserId === actor.userId);

export async function activeSubtypes(db: Db, organizationId: number) {
  return db
    .select({ code: serviceSubtypes.code, name: serviceSubtypes.name })
    .from(serviceSubtypes)
    .where(and(eq(serviceSubtypes.organizationId, organizationId), eq(serviceSubtypes.isActive, true)))
    .orderBy(asc(serviceSubtypes.sortOrder), asc(serviceSubtypes.id));
}

/** 고객에게 알린 최신 운영 반영 안내. 롤백된 배포가 섞여 있으면 표시한다. */
export async function publishedReleaseOf(db: Db, ticketId: number) {
  const [release] = await db.select().from(ticketReleaseUpdates)
    .where(eq(ticketReleaseUpdates.ticketId, ticketId))
    .orderBy(desc(ticketReleaseUpdates.publishedAt), desc(ticketReleaseUpdates.changeSetVersion)).limit(1);
  if (!release) return null;
  const [rollback] = release.deploymentIds.length ? await db.select({ id: deploymentRecords.id }).from(deploymentRecords)
    .where(and(inArray(deploymentRecords.id, release.deploymentIds), isNotNull(deploymentRecords.rolledBackAt))).limit(1) : [];
  return {
    changeSetVersion: release.changeSetVersion,
    publicUpdate: { versionName: release.versionName, summary: release.summary, verifiedAt: release.verifiedAt.toISOString(),
      publishedAt: release.publishedAt.toISOString(), rolledBack: !!rollback },
  };
}
