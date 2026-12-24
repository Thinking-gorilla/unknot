import { json, route } from "@/server/http/route";
import { jiraInput, saveJira } from "@/server/services/service-connections";

export const PUT = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: jiraInput }, async ({ app, actor, body, requestId }) =>
  json(await saveJira(app, actor, body, requestId)),
);
