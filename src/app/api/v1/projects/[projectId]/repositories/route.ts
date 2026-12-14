import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 프로젝트 저장소 연결(API 명세 23.1). 연결은 GitHub 연동 설정이라 토큰으로 할 수 없다. */
export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params, query }) =>
  json(await repos.listLinks(app, actor, params.projectId, query.get("includeRemoved") === "true")),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: repos.connectInput }, async ({ app, actor, params, body, requestId }) =>
  json(await repos.connect(app, actor, params.projectId, body, requestId), 201),
);
