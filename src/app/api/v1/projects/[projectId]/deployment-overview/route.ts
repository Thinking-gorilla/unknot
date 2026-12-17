import { json, route } from "@/server/http/route";
import { projectDeploymentOverview } from "@/server/services/project-deployment-overview";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) =>
  json(await projectDeploymentOverview(app, actor, params.projectId)),
);
