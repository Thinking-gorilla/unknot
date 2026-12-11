import { json, route } from "@/server/http/route";
import * as problems from "@/server/services/problems";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await problems.getProblem(app, actor, params.problemId)));

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: problems.problemPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await problems.updateProblem(app, actor, params.problemId, body, requestId)),
);
