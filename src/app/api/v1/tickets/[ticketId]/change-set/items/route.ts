import { json, route } from "@/server/http/route";
import * as v from "@/server/services/verification";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: v.changeSetInput }, async ({ app, actor, params, body, requestId }) =>
  json(await v.changeChangeSet(app, actor, params.ticketId, body, requestId)),
);
