import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { hashPassword } from "../auth/password";
import type { Database } from "../db/client";
import { invitations, serviceSubtypes, ticketCounters, organizations, userAccounts, users, type Role } from "../db/schema";
import { invalid } from "../http/errors";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Db = Database | Tx;

export const DEFAULT_SUBTYPES = [
  { code: "inquiry", name: "일반 문의", sortOrder: 0 },
  { code: "access_grant", name: "권한 부여", sortOrder: 1 },
  { code: "purchase", name: "구매", sortOrder: 2 },
];

/** 조직과, 조직마다 하나씩 있어야 하는 행(티켓 순번, 기본 세부 유형)을 만든다. */
export async function createOrganization(tx: Db, name: string) {
  const [organization] = await tx.insert(organizations).values({ name }).returning();
  await tx.insert(ticketCounters).values({ organizationId: organization.id });
  await tx.insert(serviceSubtypes).values(DEFAULT_SUBTYPES.map((s) => ({ ...s, organizationId: organization.id })));
  return organization;
}

export type NewHuman = {
  organizationId: number;
  email: string;
  name: string;
  password: string;
  role: Role;
  customerId?: number | null;
  allCustomers?: boolean;
};

/** 미완료 초대와 바로 등록은 같은 이메일을 동시에 사용할 수 없다. */
export async function reserveHumanEmail(tx: Tx, email: string) {
  if (email.startsWith("svc-") && email.endsWith("@service.invalid")) throw invalid("email", "NOT_ALLOWED");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`user-email:${email}`}, 0))`);
  const { rows: [address] } = await tx.execute<{ occupied: boolean }>(sql`
    select exists(select 1 from ${users} where lower(${users.email}) = ${email})
      or exists(
        select 1 from ${invitations}
        where lower(${invitations.email}) = ${email}
          and ${invitations.acceptedAt} is null and ${invitations.revokedAt} is null
      ) as occupied
  `);
  if (address.occupied) throw invalid("email", "DUPLICATE");
}

/** 사람 계정: 사용자 행과 비밀번호 계정 행을 함께 만든다. 비밀번호 규칙은 부르는 쪽이 먼저 검사한다. */
export async function createHumanUser(tx: Db, input: NewHuman) {
  const [user] = await tx
    .insert(users)
    .values({
      organizationId: input.organizationId,
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      role: input.role,
      customerId: input.customerId ?? null,
      allCustomers: input.allCustomers ?? false,
    })
    .returning();
  await tx.insert(userAccounts).values({
    userId: user.id,
    providerId: "credential",
    accountId: String(user.id),
    password: await hashPassword(input.password),
  });
  return user;
}

/** 서비스 계정: 전달되지 않는 내부 주소를 넣고 비밀번호 계정 행을 만들지 않는다. 로그인할 수 없다. */
export async function createServiceUser(
  tx: Db,
  input: { organizationId: number; name: string; role: Exclude<Role, "admin">; customerId?: number | null; allCustomers?: boolean },
) {
  const [user] = await tx
    .insert(users)
    .values({
      organizationId: input.organizationId,
      email: `svc-${randomUUID()}@service.invalid`,
      name: input.name.trim(),
      role: input.role,
      customerId: input.customerId ?? null,
      allCustomers: input.allCustomers ?? false,
      isServiceAccount: true,
    })
    .returning();
  return user;
}

export async function setPassword(tx: Db, userId: number, password: string) {
  const hashed = await hashPassword(password);
  await tx.update(userAccounts).set({ password: hashed, updatedAt: sql`now()` }).where(eq(userAccounts.userId, userId));
  await tx.update(users).set({ passwordChangedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(users.id, userId));
}
