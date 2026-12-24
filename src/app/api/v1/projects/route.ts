import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, query }) => json(await projects.listProjects(app, actor, query.get("active"), query.get("mine") === "true")));
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.projectInput }, async ({ app, actor, body, requestId }) =>
  json(await projects.createProject(app, actor, body, requestId), 201),
);
