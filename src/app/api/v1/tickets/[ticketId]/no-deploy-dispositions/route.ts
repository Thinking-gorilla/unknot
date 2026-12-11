import { json, route } from "@/server/http/route";
import { dispositionInput, recordDisposition } from "@/server/services/ticket-ops";

/** 배포 없는 처분(API 명세 22.2). */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: dispositionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await recordDisposition(app, actor, params.ticketId, body, requestId)),
);
