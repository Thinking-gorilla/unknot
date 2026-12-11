import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params, query }) =>
  json(await projects.listTasks(app, actor, params.projectId, { status: query.get("status"), cycle: query.get("cycle") })),
);
export const POST = route({ access: { kind: "session", token: ["projects:write"] }, body: projects.taskInput }, async ({ app, actor, params, body, req, requestId }) => {
  const key = req.headers.get("idempotency-key")?.trim() || null;
  const result = await projects.createTask(app, actor, params.projectId, body, key && key.length >= 8 && key.length <= 100 ? key : null, requestId);
  return json(result.task, result.created ? 201 : 200);
});
