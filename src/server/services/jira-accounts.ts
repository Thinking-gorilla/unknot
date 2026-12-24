import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import type { MyAccounts } from "@/lib/my-work";
import { JiraError, jiraClient } from "../../../packages/cli/src/shared/jira";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { githubAccounts, jiraAccounts, projectMembers, users } from "../db/schema";
import { fail, invalid, logError } from "../http/errors";
import { openSecret, sealSecret } from "../security/keys";
import type { Db } from "./accounts";
import { audit } from "./audit";
import { jiraOf } from "./service-connections";

/** 직원 본인의 Jira·GitHub 계정(API 명세 28장, 코드·상태 정의서 24.1). */
export const jiraAccountInput = z.strictObject({
  email: z.string().trim().max(254).pipe(z.email()),
  token: z.string().trim().min(1).max(2000),
});
export const githubLoginInput = z.strictObject({ login: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{1,100}$/).nullable() });

// 용도에 사용자를 넣어, 암호문을 다른 사람의 행에 옮겨도 열리지 않게 한다.
const purpose = (userId: number) => "unknot:jira-account:" + userId;

/** 조직이 연결한 Jira 사이트. 토큰은 이 주소로만 보낸다. */
export function jiraSite(app: App) {
  const { JIRA_URL } = app.jira ?? app.env;
  try {
    return JIRA_URL ? new URL(JIRA_URL).origin : null;
  } catch {
    return null;
  }
}

export const jiraAccountOf = async (db: Db, userId: number) => (await db.select().from(jiraAccounts).where(eq(jiraAccounts.userId, userId)))[0];

/**
 * 요청한 사람의 계정으로 여는 Jira. 연결하지 않았으면 멈춘다. 공용 계정으로 대신하면 다른 이름으로 게시되고,
 * 본인이 볼 수 없는 이슈가 보인다. 계정을 가질 수 없는 서비스 계정만 공용 계정을 쓴다.
 */
export async function jiraOfActor(app: App, actor: Actor) {
  const site = jiraSite(app);
  if (!site) throw fail("JIRA_NOT_CONFIGURED");
  if (actor.isServiceAccount) {
    try {
      return jiraOf(app);
    } catch {
      throw fail("JIRA_NOT_CONFIGURED");
    }
  }
  const row = await jiraAccountOf(app.db, actor.userId);
  const token = row?.site === site ? openSecret(app.env.AUTH_SECRET, purpose(actor.userId), row.tokenSealed) : null;
  if (!token) throw fail("JIRA_ACCOUNT_REQUIRED");
  return jiraClient({ JIRA_URL: site, JIRA_EMAIL: row.email, JIRA_TOKEN: token });
}

/** Jira 조회 실패를 화면에 줄 오류로 바꾼다. 401은 토큰이 만료됐거나 폐기된 것이다. */
export const jiraFailure = (error: unknown) => fail(error instanceof JiraError && error.status === 401 ? "JIRA_ACCOUNT_REJECTED" : "ISSUE_LOOKUP_FAILED");

/** Jira 계정 ID에 해당하는 프로젝트 구성원의 공개 ID. */
export async function usersOfJira(db: Db, projectId: number, accountIds: string[]) {
  if (!accountIds.length) return new Map<string, string>();
  const rows = await db.select({ accountId: jiraAccounts.accountId, userId: users.publicId }).from(jiraAccounts)
    .innerJoin(users, eq(users.id, jiraAccounts.userId))
    .innerJoin(projectMembers, and(eq(projectMembers.userId, users.id), eq(projectMembers.projectId, projectId)))
    .where(and(inArray(jiraAccounts.accountId, accountIds), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])));
  return new Map(rows.map((row) => [row.accountId, row.userId]));
}

export async function myAccounts(app: App, actor: Actor): Promise<MyAccounts> {
  const site = jiraSite(app);
  const row = await jiraAccountOf(app.db, actor.userId);
  const [github] = await app.db.select({ login: githubAccounts.login }).from(githubAccounts).where(eq(githubAccounts.userId, actor.userId));
  return {
    jiraSite: site,
    jira: row ? { email: row.email, name: row.accountName, connectedAt: row.connectedAt.toISOString(),
      usable: row.site === site && openSecret(app.env.AUTH_SECRET, purpose(actor.userId), row.tokenSealed) !== null } : null,
    github: github?.login ?? null,
  };
}

export async function saveJiraAccount(app: App, actor: Actor, input: z.infer<typeof jiraAccountInput>, requestId: string) {
  const site = jiraSite(app);
  if (!site) throw fail("JIRA_NOT_CONFIGURED");
  const account = await jiraClient({ JIRA_URL: site, JIRA_EMAIL: input.email, JIRA_TOKEN: input.token }).account().catch((error) => {
    logError("[jira] 본인 계정 확인 실패", error);
    throw fail(error instanceof JiraError && error.status < 500 && error.status !== 429 ? "SERVICE_REJECTED" : "SERVICE_UNREACHABLE");
  });
  await app.db.transaction(async (tx) => {
    const [taken] = await tx.select({ id: jiraAccounts.userId }).from(jiraAccounts)
      .where(and(eq(jiraAccounts.organizationId, actor.organizationId), eq(jiraAccounts.accountId, account.id), ne(jiraAccounts.userId, actor.userId)));
    if (taken) throw invalid("email", "DUPLICATE");
    const values = { site, email: input.email, accountId: account.id, accountName: account.name,
      tokenSealed: sealSecret(app.env.AUTH_SECRET, purpose(actor.userId), input.token), connectedAt: app.now() };
    await tx.insert(jiraAccounts).values({ ...values, userId: actor.userId, organizationId: actor.organizationId })
      .onConflictDoUpdate({ target: jiraAccounts.userId, set: values });
    await audit(tx, { actor, requestId }, { action: "user.jira_connected", targetType: "user", targetId: actor.userPublicId, after: { site, account: account.name } });
  });
  return myAccounts(app, actor);
}

export async function removeJiraAccount(app: App, actor: Actor, requestId: string) {
  await app.db.transaction(async (tx) => {
    const [row] = await tx.delete(jiraAccounts).where(eq(jiraAccounts.userId, actor.userId)).returning();
    if (row) await audit(tx, { actor, requestId }, { action: "user.jira_disconnected", targetType: "user", targetId: actor.userPublicId, before: { site: row.site, account: row.accountName } });
  });
  return myAccounts(app, actor);
}

export async function setGithubLogin(app: App, actor: Actor, login: string | null, requestId: string) {
  await app.db.transaction(async (tx) => {
    const [before] = await tx.delete(githubAccounts).where(eq(githubAccounts.userId, actor.userId)).returning();
    if (login) {
      const [added] = await tx.insert(githubAccounts).values({ organizationId: actor.organizationId, userId: actor.userId, login }).onConflictDoNothing().returning();
      if (!added) throw invalid("login", "DUPLICATE");
    }
    await audit(tx, { actor, requestId }, { action: "github_account.updated", targetType: "github_account", targetId: null, before: { login: before?.login ?? null }, after: { login } });
  });
  return myAccounts(app, actor);
}
