import { json, route } from "@/server/http/route";
import { githubTokenInput, saveGithubToken } from "@/server/services/service-connections";

export const PUT = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: githubTokenInput }, async ({ app, actor, body, requestId }) =>
  json(await saveGithubToken(app, actor, body, requestId)),
);
