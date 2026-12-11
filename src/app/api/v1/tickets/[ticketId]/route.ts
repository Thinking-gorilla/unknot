import { json, route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as ops from "@/server/services/ticket-ops";
import * as tickets from "@/server/services/tickets";

export const GET = route({ access: { kind: "session", token: ["tickets:read"] } }, async ({ app, actor, params }) =>
  json(await tickets.getTicket(app, actor, { publicId: uuid.safeParse(params.ticketId).data ?? "00000000-0000-0000-0000-000000000000" })),
);

export const PATCH = route({ access: { kind: "session", token: ["tickets:write"] }, body: ops.updateTicketInput }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.updateTicket(app, actor, params.ticketId, body, requestId)),
);
