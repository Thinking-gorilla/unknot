import { json, route } from "@/server/http/route";
import * as monitoring from "@/server/services/monitoring";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: monitoring.sourcePatch }, async ({ app, actor, params, body, requestId }) =>
  json(await monitoring.updateSource(app, actor, params.sourceId, body, requestId)),
);
