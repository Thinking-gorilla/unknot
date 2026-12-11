import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params }) => json(await projects.getProject(app, actor, params.projectId)));
export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.projectPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.updateProject(app, actor, params.projectId, body, requestId)),
);
