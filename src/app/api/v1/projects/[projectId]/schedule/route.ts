import { json, route } from "@/server/http/route";
import { projectSchedule } from "@/server/services/projects";

/** 프로젝트 간트(API 명세 18.4). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await projectSchedule(app, actor, params.projectId, { from: query.get("from"), to: query.get("to") })),
);
