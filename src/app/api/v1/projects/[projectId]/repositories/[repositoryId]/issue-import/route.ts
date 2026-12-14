import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 저장소 연결의 이슈 가져오기 범위(API 명세 23.1). 켜면 최초 가져오기를 큐에 넣는다. */
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: repos.importInput }, async ({ app, actor, params, body, requestId }) =>
  json(await repos.setLinkImport(app, actor, params.projectId, params.repositoryId, body, requestId), 202),
);
