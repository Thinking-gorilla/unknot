import { json, route } from "@/server/http/route";
import * as v from "@/server/services/verification";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: v.qaInput }, async ({ app, actor, params, body, requestId }) =>
  json(await v.recordQa(app, actor, params.ticketId, body, requestId), 201),
);
