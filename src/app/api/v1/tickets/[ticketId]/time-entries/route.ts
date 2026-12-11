import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"], token: ["tickets:write"] }, body: ops.timeEntryInput }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.logTime(app, actor, params.ticketId, body, requestId), 201),
);
