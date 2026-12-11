import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params, query }) =>
  json(await ops.participantCandidates(app, actor, params.ticketId, query.get("query"))),
);
