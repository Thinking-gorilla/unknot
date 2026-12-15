import { json, route } from "@/server/http/route";
import { applyReleaseAction, deploymentOptions, releaseActionInput, savePlan, updatePlanInput } from "@/server/services/release-plans";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await deploymentOptions(app, actor, params.projectId, params.repositoryId, params.releaseId, query.get("cursor"))),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: releaseActionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await applyReleaseAction(app, actor, params.projectId, params.repositoryId, params.releaseId, body, requestId)),
);

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: updatePlanInput }, async ({ app, actor, params, body, requestId }) =>
  json(await savePlan(app, actor, params.projectId, params.repositoryId, { kind: "update", releaseId: params.releaseId, body }, requestId)),
);
