import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

/** 주기의 운영 반영 근거(F-24, API 명세 19.4). 배포를 실행하거나 승인하지 않는다. */
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: projects.releaseInput }, async ({ app, actor, params, body, requestId }) =>
  json(await projects.setCycleRelease(app, actor, params.projectId, params.cycleId, body.deploymentId, requestId)),
);

export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query, requestId }) =>
  json(await projects.clearCycleRelease(app, actor, params.projectId, params.cycleId, query.get("repository"), requestId)),
);
