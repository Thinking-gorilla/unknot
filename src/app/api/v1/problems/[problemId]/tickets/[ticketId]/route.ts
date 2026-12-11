import { json, route } from "@/server/http/route";
import * as problems from "@/server/services/problems";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await problems.linkTicket(app, actor, params.problemId, params.ticketId, true, requestId)),
);

export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await problems.linkTicket(app, actor, params.problemId, params.ticketId, false, requestId)),
);
