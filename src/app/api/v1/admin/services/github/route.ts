import { json, route } from "@/server/http/route";
import { githubInput, saveGithub } from "@/server/services/service-connections";

export const PUT = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: githubInput }, async ({ app, actor, body, requestId }) =>
  json(await saveGithub(app, actor, body, requestId)),
);
