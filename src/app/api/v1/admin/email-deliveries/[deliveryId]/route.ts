import { json, route } from "@/server/http/route";
import * as inbound from "@/server/services/inbound-mail";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params }) => json(await inbound.getInbound(app, actor, params.deliveryId)));
