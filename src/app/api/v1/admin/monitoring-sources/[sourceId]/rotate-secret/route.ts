import { json, route } from "@/server/http/route";
import * as monitoring from "@/server/services/monitoring";

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true } }, async ({ app, actor, params, requestId }) =>
  json(await monitoring.rotateSourceSecret(app, actor, params.sourceId, requestId)),
);
