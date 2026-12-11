import { json, route } from "@/server/http/route";
import { ticketKnowledge } from "@/server/services/knowledge";

/** 티켓의 지식 문서(API 명세 20.5). 고객에게는 게시된 공개 FAQ만. */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => json(await ticketKnowledge(app, actor, params.ticketId)));
