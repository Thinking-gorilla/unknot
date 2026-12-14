import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 저장소 연결 빼기(API 명세 23.1). 진행 중 이관·작업 이슈가 있으면 REPOSITORY_BUSY. */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: repos.removeInput }, async ({ app, actor, params, body, requestId }) =>
  json(await repos.removeLink(app, actor, params.projectId, params.repositoryId, body.reason ?? null, requestId)),
);
