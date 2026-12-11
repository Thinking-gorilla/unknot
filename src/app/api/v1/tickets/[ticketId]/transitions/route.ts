import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session", token: ["tickets:write"] }, body: ops.transitionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.transitionTicket(app, actor, params.ticketId, body, requestId)),
);
