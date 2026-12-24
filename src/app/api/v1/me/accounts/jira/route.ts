import { json, route } from "@/server/http/route";
import { jiraAccountInput, removeJiraAccount, saveJiraAccount } from "@/server/services/jira-accounts";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"], reauth: true }, body: jiraAccountInput }, async ({ app, actor, body, requestId }) =>
  json(await saveJiraAccount(app, actor, body, requestId)),
);
export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, requestId }) => json(await removeJiraAccount(app, actor, requestId)));
