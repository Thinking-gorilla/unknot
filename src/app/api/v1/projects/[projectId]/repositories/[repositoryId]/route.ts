import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 저장소 연결 하나(API 명세 23.1, 23.2). */
export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params }) =>
  json(await repos.getLink(app, actor, params.projectId, params.repositoryId)),
);

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: repos.linkPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await repos.updateLink(app, actor, params.projectId, params.repositoryId, body, requestId)),
);
