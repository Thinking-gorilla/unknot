import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await projects.completeCycle(app, actor, params.cycleId, requestId)),
);
