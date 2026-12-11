import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session" }, body: ops.participantInput }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.addParticipant(app, actor, params.ticketId, body.userId, requestId)),
);
