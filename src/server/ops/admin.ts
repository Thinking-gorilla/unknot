import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { checkPasswordPolicy } from "../auth/password";
import type { Database } from "../db/client";
import { apiTokens, mailDeliveries, organizations, userSessions, users } from "../db/schema";
import type { Queue } from "../integrations/queue";
import { createHumanUser, createOrganization, setPassword } from "../services/accounts";
import { audit } from "../services/audit";

// 서버에서 실행하는 운영 명령(API 명세 11장). 서버에 들어갈 수 있는 사람만 실행할 수 있다는 점이 권한 검사다.

export class OpsError extends Error {}

const PROBLEMS = {
  TOO_SHORT: "비밀번호는 10자 이상이어야 합니다.",
  TOO_LONG: "비밀번호는 128자 이하여야 합니다.",
  WEAK_PASSWORD: "흔하거나 이름·이메일이 들어간 비밀번호는 쓸 수 없습니다.",
};

function assertPassword(password: string, related: string[]) {
  const problem = checkPasswordPolicy(password, related);
  if (problem) throw new OpsError(PROBLEMS[problem]);
}

const cleanEmail = (value: string) => {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new OpsError("이메일 형식이 올바르지 않습니다.");
  return email;
};

/** 첫 관리자를 만든다. 조직이 없으면 함께 만든다. 그 조직에 관리자가 이미 있으면 실패한다. */
export async function bootstrapAdmin(db: Database, input: { organizationName: string; name: string; email: string; password: string }) {
  const organizationName = input.organizationName.trim();
  const name = input.name.trim();
  const email = cleanEmail(input.email);
  if (!organizationName || organizationName.length > 100) throw new OpsError("조직 이름은 1 ~ 100자입니다.");
  if (!name || name.length > 50) throw new OpsError("이름은 1 ~ 50자입니다.");
  assertPassword(input.password, [email, name]);
  return db.transaction(async (tx) => {
    // 동시에 두 번 실행해도 관리자가 둘 생기지 않게 직렬화한다.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('unknot:admin-bootstrap', 0))`);
    const [existing] = await tx.select().from(organizations).where(eq(organizations.name, organizationName));
    if (!existing && (await tx.select({ id: organizations.id }).from(organizations).limit(1)).length > 0) {
      throw new OpsError("다른 이름의 조직이 이미 있습니다. 이번 출시는 조직 하나로 운영합니다.");
    }
    const organization = existing ?? (await createOrganization(tx, organizationName));
    const [admin] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.organizationId, organization.id), eq(users.role, "admin")))
      .limit(1);
    if (admin) throw new OpsError("이 조직에는 관리자가 이미 있습니다. 관리자를 더하려면 화면에서 초대하세요. 로그인할 수 없으면 recover 를 쓰세요.");
    if ((await tx.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email))).length > 0) {
      throw new OpsError("이미 쓰고 있는 이메일입니다.");
    }
    const user = await createHumanUser(tx, { organizationId: organization.id, email, name, password: input.password, role: "admin" });
    await audit(
      tx,
      { system: true, organizationId: organization.id },
      { action: "admin.bootstrapped", targetType: "user", targetId: user.publicId, after: { organization: organization.name, createdOrganization: !existing } },
    );
    return { organization: organization.name, email, createdOrganization: !existing };
  });
}

/**
 * 로그인할 수 없게 된 관리자를 되살린다. 비밀번호를 바꾸고,
 * 세션을 끝내고, 개인 토큰을 폐기하고, 다른 활성 관리자에게 알린다.
 */
export async function recoverAdmin(
  db: Database,
  queue: Queue,
  input: { email: string; reason: string; password: string; operator: string },
) {
  const email = cleanEmail(input.email);
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new OpsError("사유는 1 ~ 500자입니다.");
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(sql`lower(${users.email})`, email))
      .for("update");
    if (!user || user.role !== "admin" || user.status !== "active" || user.isServiceAccount) {
      throw new OpsError("활성 관리자 계정이 아닙니다.");
    }
    assertPassword(input.password, [email, user.name]);
    const now = new Date();
    await setPassword(tx, user.id, input.password);
    await tx.delete(userSessions).where(eq(userSessions.userId, user.id));
    const revoked = await tx
      .update(apiTokens)
      .set({ revokedAt: now, revokeReason: "admin_recovered" })
      .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
      .returning({ id: apiTokens.id });
    await audit(
      tx,
      { system: true, organizationId: user.organizationId },
      { action: "admin.recovered", targetType: "user", targetId: user.publicId, reason, after: { operator: input.operator, revokedTokens: revoked.length } },
    );
    const others = await tx
      .select()
      .from(users)
      .where(and(eq(users.organizationId, user.organizationId), eq(users.role, "admin"), eq(users.status, "active"), ne(users.id, user.id)));
    for (const other of others) {
      const [delivery] = await tx
        .insert(mailDeliveries)
        .values({
          organizationId: user.organizationId,
          kind: "admin_notice",
          toEmail: other.email,
          detail: {
            title: "관리자 계정 복구",
            message: `서버 명령으로 관리자 ${user.name}(${user.email}) 계정을 복구했습니다. 비밀번호가 바뀌고 모든 세션과 개인 토큰이 끝났습니다.\n실행한 서버 계정: ${input.operator}\n사유: ${reason}`,
          },
        })
        .returning();
      await queue.sendMail(tx, delivery.publicId);
    }
    return { email, notified: others.length, revokedTokens: revoked.length };
  });
}
