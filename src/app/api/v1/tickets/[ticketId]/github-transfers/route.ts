import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";
import { idempotencyKeyOf } from "@/server/services/tickets";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: gh.transferInput }, async ({ app, actor, params, body, req, requestId }) => {
  const result = await gh.requestTransfer(app, actor, params.ticketId, body.previewId, idempotencyKeyOf(req.headers), requestId);
  return json(result.transfer, result.created ? 202 : 200);
});
