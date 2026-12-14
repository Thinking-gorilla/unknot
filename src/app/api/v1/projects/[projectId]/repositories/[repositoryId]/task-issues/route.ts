import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 저장소에 연결된 작업 이슈(API 명세 23.2). */
export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params, query }) =>
  json(await repos.linkTaskIssues(app, actor, params.projectId, params.repositoryId, { limit: limitOf(query), cursor: query.get("cursor") })),
);
