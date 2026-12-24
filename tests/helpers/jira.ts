import { eq } from "drizzle-orm";
import type { App } from "@/server/app";
import { jiraAccounts, users } from "@/server/db/schema";
import { sealSecret } from "@/server/security/keys";

/** 사용자에게 본인 Jira 계정을 연결한다. 토큰은 "token-이름"이다. */
export async function linkJira(app: App, userId: number, site: string, name: string) {
  const [user] = await app.db.select().from(users).where(eq(users.id, userId));
  await app.db.insert(jiraAccounts).values({ userId, organizationId: user.organizationId, site, email: name + "@example.test", accountId: "acc-" + name, accountName: name,
    tokenSealed: sealSecret(app.env.AUTH_SECRET, "unknot:jira-account:" + userId, "token-" + name) });
}
