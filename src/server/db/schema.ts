import { boolean, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** 운영 조직. 첫 출시는 한 조직이 여러 고객사를 지원한다 (기술 설계서 §3). */
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 고객사. 고객사 범위의 모든 리소스는 조직·고객사 관계를 따라간다. */
export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("customers_org_name_unique").on(table.organizationId, table.name)],
);

/** 워커 프로세스의 생존 신호. 웹과 워커가 같은 코드 버전인지 상태 확인에서 비교한다. */
export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  buildId: text("build_id").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});
