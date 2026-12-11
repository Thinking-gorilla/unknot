import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true } }, async ({ app, actor, requestId }) => json(await gh.disconnect(app, actor, requestId)));
