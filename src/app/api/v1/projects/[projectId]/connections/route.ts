import { json, route } from "@/server/http/route";
import { projectConnections } from "@/server/services/project-connections";

/** 프로젝트 연동 상태(API 명세 29장). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await projectConnections(app, actor, params.projectId)));
