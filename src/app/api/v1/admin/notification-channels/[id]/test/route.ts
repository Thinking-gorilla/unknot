import { json, route } from "@/server/http/route";
import { testChannel } from "@/server/services/channels";

export const POST = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params, requestId }) => json(await testChannel(app, actor, params.id, requestId), 202));
