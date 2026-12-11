import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.confirmationInput }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.confirmStage(app, actor, params.cycleId, body, requestId)),
);
