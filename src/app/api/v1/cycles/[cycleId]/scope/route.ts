import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.reasonInput }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.confirmScope(app, actor, params.cycleId, body.reason, requestId)),
);
