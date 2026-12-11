import { json, route } from "@/server/http/route";
import { getApproval } from "@/server/services/approvals";

/** 사전 승인 상태(API 명세 22.5). 직원과 그 티켓의 승인자. */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => json(await getApproval(app, actor, params.ticketId)));
