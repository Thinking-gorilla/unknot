import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params }) => json(await projects.getTask(app, actor, params.taskId)));
export const PATCH = route({ access: { kind: "session", token: ["projects:write"] }, body: projects.taskPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.updateTask(app, actor, params.taskId, body, requestId)),
);
