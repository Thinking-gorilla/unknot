import { json, route } from "@/server/http/route";
import { githubLoginInput, setGithubLogin } from "@/server/services/jira-accounts";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: githubLoginInput }, async ({ app, actor, body, requestId }) =>
  json(await setGithubLogin(app, actor, body.login, requestId)),
);
