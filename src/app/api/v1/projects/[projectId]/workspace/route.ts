import { json, route } from "@/server/http/route";
import { projectDevelopment, projectTickets } from "@/server/services/project-workspace";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(query.get("view") === "development" ? await projectDevelopment(app, actor, params.projectId, query.get("after")) : await projectTickets(app, actor, params.projectId)));
