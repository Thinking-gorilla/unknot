import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const PUT = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: gh.reposInput }, async ({ app, actor, body, requestId }) =>
  json(await gh.setAllowedRepositories(app, actor, body, requestId)),
);
