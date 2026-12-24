import { json, route } from "@/server/http/route";
import { jiraKeysInput, setJiraKeys } from "@/server/services/service-connections";

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: jiraKeysInput }, async ({ app, actor, params, body, requestId }) =>
  json(await setJiraKeys(app, actor, params.projectId, body, requestId)),
);
