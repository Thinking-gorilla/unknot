import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import { createPlanInput, listPlans, savePlan } from "@/server/services/release-plans";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await listPlans(app, actor, params.projectId, params.repositoryId, query.get("cursor"), limitOf(query))),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: createPlanInput }, async ({ app, actor, params, body, requestId }) =>
  json(await savePlan(app, actor, params.projectId, params.repositoryId, { kind: "create", body }, requestId), 201),
);
