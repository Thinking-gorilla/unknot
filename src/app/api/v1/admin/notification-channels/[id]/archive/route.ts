import { json, route } from "@/server/http/route";
import { archiveChannel } from "@/server/services/channels";

export const POST = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params, requestId }) => json(await archiveChannel(app, actor, params.id, requestId)));
