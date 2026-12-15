import { json, route } from "@/server/http/route";
import { rotateChannelSecret } from "@/server/services/channels";

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true } }, async ({ app, actor, params, requestId }) =>
  json(await rotateChannelSecret(app, actor, params.id, requestId)),
);
