import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { agentCustomerAccess, customers, ticketParticipants, tickets } from "../db/schema";
import type { Db } from "./accounts";

/** 담당자가 볼 수 있는 고객사. 관리자와 전체 범위 담당자는 "all". */
export async function staffCustomerScope(db: Db, actor: Actor): Promise<"all" | number[]> {
  if (actor.role === "admin" || (actor.role === "agent" && actor.allCustomers)) return "all";
  if (actor.role !== "agent") return [];
  const rows = await db
    .select({ id: agentCustomerAccess.customerId })
    .from(agentCustomerAccess)
    .where(eq(agentCustomerAccess.userId, actor.userId));
  return rows.map((row) => row.id);
}

/** 자기 범위의 활성 고객사를 공개 식별값으로 찾는다. 없거나 범위 밖이면 undefined. */
export async function customerInScope(app: App, actor: Actor, publicId: string, db: Db = app.db) {
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.publicId, publicId), eq(customers.organizationId, actor.organizationId)));
  if (!customer) return undefined;
  const scope = await staffCustomerScope(db, actor);
  return scope === "all" || scope.includes(customer.id) ? customer : undefined;
}

/**
 * 티켓 조회 범위(코드·상태 정의서 1.1). 목록, 상세, 첨부가 모두 이 조건을 쓴다.
 * 화면 세션과 토큰 요청이 같은 함수를 지난다.
 */
export async function ticketScope(db: Db, actor: Actor): Promise<SQL> {
  const sameOrg = eq(tickets.organizationId, actor.organizationId);
  const participating = sql`exists (select 1 from ${ticketParticipants} where ${ticketParticipants.ticketId} = ${tickets.id} and ${ticketParticipants.userId} = ${actor.userId})`;
  switch (actor.role) {
    case "admin":
      return sameOrg;
    case "agent": {
      const scope = await staffCustomerScope(db, actor);
      if (scope === "all") return sameOrg;
      const noCustomer = isNull(tickets.customerId);
      return and(sameOrg, scope.length ? or(noCustomer, inArray(tickets.customerId, scope)) : noCustomer)!;
    }
    case "customer_admin":
      return and(sameOrg, eq(tickets.customerId, actor.customerId!))!;
    default:
      return and(sameOrg, participating)!;
  }
}
