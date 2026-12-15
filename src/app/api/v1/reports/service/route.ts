import { json, route } from "@/server/http/route";
import { reportQuery, serviceReport } from "@/server/services/reports";

/** 서비스 리포트(API 명세 24.1). 세션 전용. */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) => json(await serviceReport(app, actor, reportQuery(query))));
