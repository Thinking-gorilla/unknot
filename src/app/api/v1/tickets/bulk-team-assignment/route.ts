import { json, route } from "@/server/http/route";
import * as views from "@/server/services/ticket-views";

/** 일괄 팀 배정(API 명세 21.4). 건별 결과를 200으로 돌려준다. */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: views.bulkInput }, async ({ app, actor, body, requestId }) => json(await views.bulkTeamAssignment(app, actor, body, requestId)));
