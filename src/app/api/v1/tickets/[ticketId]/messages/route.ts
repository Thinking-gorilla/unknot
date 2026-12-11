import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";
import { idempotencyKeyOf } from "@/server/services/tickets";

export const POST = route(
  { access: { kind: "session", token: ["tickets:write", "notes:write"] }, body: ops.messageInput },
  async ({ app, actor, params, body, req, requestId }) => {
    const result = await ops.addMessage(app, actor, params.ticketId, body, idempotencyKeyOf(req.headers), requestId);
    return json({ message: result.message, ticket: result.ticket }, result.created ? 201 : 200);
  },
);
