import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: gh.manualLinkInput }, async ({ app, actor, params, body, requestId }) =>
  json(await gh.manualLink(app, actor, params.ticketId, params.transferId, body, requestId)),
);
