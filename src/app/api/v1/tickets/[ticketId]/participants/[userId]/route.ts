import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const DELETE = route({ access: { kind: "session" } }, async ({ app, actor, params, requestId }) =>
  json(await ops.removeParticipant(app, actor, params.ticketId, params.userId, requestId)),
);
