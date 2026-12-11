import { and, eq, inArray } from "drizzle-orm";
import type { App } from "../app";
import { customers, tickets, triageRuns } from "../db/schema";
import { TRIAGE_QUEUE, TRIAGE_RETRY } from "../integrations/queue";
import type { Db } from "./accounts";

/**
 * AI 분류 추천 실행을 넣는다(코드·상태 정의서 12.1). DB와 큐만 쓰는 잎 모듈이라 tickets 서비스가 불러도 순환하지 않는다.
 */
type TicketRef = Pick<typeof tickets.$inferSelect, "id" | "customerId">;

/** 서버 설정과 고객사 설정이 모두 켜져 있어야 추천한다. 고객사 없는 티켓은 추천하지 않는다. */
export async function triageEnabled(app: App, db: Db, ticket: TicketRef) {
  if (!app.ai || !ticket.customerId) return false;
  const [customer] = await db.select({ on: customers.aiTriageEnabled }).from(customers).where(eq(customers.id, ticket.customerId));
  return Boolean(customer?.on);
}

/**
 * 같은 실행 키가 있으면 그 실행을, 진행 중인 실행이 있으면 그 실행을 돌려준다(created=false).
 * 새 실행이면 같은 트랜잭션에서 큐에 넣는다.
 */
export async function enqueueTriage(app: App, tx: Db, ticket: TicketRef, runKey: string, requestedBy: number | null) {
  const [same] = await tx.select().from(triageRuns).where(and(eq(triageRuns.ticketId, ticket.id), eq(triageRuns.runKey, runKey)));
  if (same) return { run: same, created: false };
  const [active] = await tx
    .select()
    .from(triageRuns)
    .where(and(eq(triageRuns.ticketId, ticket.id), inArray(triageRuns.status, ["queued", "running"])));
  if (active) return { run: active, created: false };
  const [run] = await tx.insert(triageRuns).values({ ticketId: ticket.id, runKey, requestedBy, model: app.ai?.model ?? null }).returning();
  await app.queue.send(tx, TRIAGE_QUEUE, { runId: run.publicId }, { retry: TRIAGE_RETRY });
  return { run, created: true };
}

/** 접수 트랜잭션 안에서 부른다. 꺼져 있으면 아무것도 하지 않는다. */
export async function autoTriage(app: App, tx: Db, ticket: TicketRef) {
  if (await triageEnabled(app, tx, ticket)) await enqueueTriage(app, tx, ticket, "auto", null);
}
