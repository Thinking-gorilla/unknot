import { json, route } from "@/server/http/route";
import { feedbackInput, resolutionFeedback } from "@/server/services/ticket-ops";

/** 고객 해결 확인(API 명세 22.3). 요청자 쪽만. */
export const POST = route({ access: { kind: "session" }, body: feedbackInput }, async ({ app, actor, params, body, requestId }) =>
  json(await resolutionFeedback(app, actor, params.ticketId, body, requestId)),
);
