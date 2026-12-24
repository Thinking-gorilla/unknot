import path from "node:path";
import { eq } from "drizzle-orm";
import { createHumanUser, createOrganization } from "../services/accounts";
import { createDatabase } from "./client";
import { customers, organizations, projects, requestForms } from "./schema";

export const SEED_ORGANIZATION = "unknot 운영 조직";
export const SEED_CUSTOMERS = ["고객 A", "고객 B"];
/** 개발용 계정의 공통 비밀번호. 운영 DB에는 시드를 넣지 않는다. */
export const SEED_PASSWORD = "unknot-dev-password-1";
export const SEED_USERS = [
  { email: "admin@unknot.test", name: "관리자", role: "admin" },
  { email: "agent@unknot.test", name: "담당자", role: "agent", allCustomers: true },
  { email: "member@unknot.test", name: "직원 요청자", role: "member" },
  { email: "boss@customer-a.test", name: "고객 A 관리자", role: "customer_admin", customer: "고객 A" },
  { email: "user@customer-a.test", name: "고객 A 사용자", role: "customer", customer: "고객 A" },
  { email: "user@customer-b.test", name: "고객 B 사용자", role: "customer", customer: "고객 B" },
] as const;

/**
 * 개발·시험용 데이터. 조직, 고객사 2개, 역할별 계정, 공개 양식, 프로젝트를 넣는다.
 * 이미 넣었으면 아무것도 하지 않는다. 알려진 비밀번호의 계정을 만들므로 운영에서는 거절한다.
 */
export async function runSeed(connectionString: string) {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "1") {
    throw new Error("운영 환경에는 시드 데이터를 넣지 않습니다. 첫 관리자는 `admin bootstrap` 으로 만드세요.");
  }
  const { db, close } = createDatabase(connectionString, { statementTimeoutMs: 0, idleInTransactionTimeoutMs: 0 });
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(organizations).where(eq(organizations.name, SEED_ORGANIZATION));
      if (existing) return false;
      const organization = await createOrganization(tx, SEED_ORGANIZATION);
      const created = await tx
        .insert(customers)
        .values(SEED_CUSTOMERS.map((name) => ({ organizationId: organization.id, name })))
        .returning();
      const customerId = (name?: string) => created.find((customer) => customer.name === name)?.id ?? null;
      let adminId = 0;
      for (const user of SEED_USERS) {
        const row = await createHumanUser(tx, {
          organizationId: organization.id,
          email: user.email,
          name: user.name,
          password: SEED_PASSWORD,
          role: user.role,
          customerId: customerId("customer" in user ? user.customer : undefined),
          allCustomers: "allCustomers" in user && user.allCustomers,
        });
        if (user.role === "admin") adminId = row.id;
      }
      await tx.insert(requestForms).values([
        { organizationId: organization.id, slug: "support", name: "지원 요청", createdBy: adminId },
        { organizationId: organization.id, slug: "customer-a", name: "고객 A 문의", customerId: customerId("고객 A"), createdBy: adminId },
      ]);
      await tx.insert(projects).values({ organizationId: organization.id, name: "예시 프로젝트" });
      return true;
    });
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 필요합니다.");
  runSeed(url).then(
    (inserted) => console.log(inserted ? `시드 데이터를 넣었습니다. 계정 비밀번호: ${SEED_PASSWORD}` : "시드 데이터가 이미 있습니다."),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
