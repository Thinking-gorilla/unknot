import { json, route } from "@/server/http/route";
import * as inbound from "@/server/services/inbound-mail";

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: inbound.reprocessInput }, async ({ app, actor, params, body, requestId }) =>
  json(await inbound.reprocessInbound(app, actor, params.deliveryId, body, requestId)),
);
