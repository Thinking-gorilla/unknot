import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.membersInput }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.setMembers(app, actor, params.projectId, body, requestId)),
);
