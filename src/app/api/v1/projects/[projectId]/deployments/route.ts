import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";

/** 프로젝트 배포 이력(API 명세 19.4, 23.2). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(
    await projects.projectDeployments(app, actor, params.projectId, {
      environment: query.get("environment"),
      result: query.get("result"),
      kind: query.get("kind"),
      repository: query.get("repository"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);
