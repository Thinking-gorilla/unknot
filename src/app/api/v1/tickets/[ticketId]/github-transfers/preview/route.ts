import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: gh.previewInput }, async ({ app, actor, params, body }) => json(await gh.previewTransfer(app, actor, params.ticketId, body)));
