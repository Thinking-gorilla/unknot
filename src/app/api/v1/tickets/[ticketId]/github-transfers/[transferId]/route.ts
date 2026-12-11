import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await gh.getTransfer(app, actor, params.ticketId, params.transferId)));
