import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";
import { idempotencyKeyOf } from "@/server/services/tickets";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"], token: ["notes:write"] }, body: ops.draftInput }, async ({ app, actor, params, body, req, requestId }) => {
  const result = await ops.createDraft(app, actor, params.ticketId, body, idempotencyKeyOf(req.headers), requestId);
  return json(result.draft, result.created ? 201 : 200);
});
