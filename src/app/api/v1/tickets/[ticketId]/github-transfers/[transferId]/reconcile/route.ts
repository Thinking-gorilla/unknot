import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => json(await gh.reconcileTransfer(app, actor, params.ticketId, params.transferId, requestId)));
