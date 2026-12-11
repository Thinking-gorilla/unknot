import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";
import { getProject } from "@/server/services/projects";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: gh.projectRepoInput }, async ({ app, actor, params, body, requestId }) => {
  await gh.setProjectRepository(app, actor, params.projectId, body.repositoryId, requestId);
  return json(await getProject(app, actor, params.projectId));
});
