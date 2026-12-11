import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

/** GitHub Project 지정(API 명세 19.1). */
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.githubProjectInput }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.setGithubProject(app, actor, params.projectId, body.githubProjectId, requestId)),
);
