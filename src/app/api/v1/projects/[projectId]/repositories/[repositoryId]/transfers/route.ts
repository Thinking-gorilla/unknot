import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as repos from "@/server/services/project-repositories";

/** 저장소에 이관된 티켓(API 명세 23.2). */
export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params, query }) =>
  json(await repos.linkTransfers(app, actor, params.projectId, params.repositoryId, { status: query.get("status"), limit: limitOf(query), cursor: query.get("cursor") })),
);
