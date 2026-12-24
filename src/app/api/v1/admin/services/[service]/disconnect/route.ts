import { json, route } from "@/server/http/route";
import { disconnectInput, disconnectService, serviceOf } from "@/server/services/service-connections";

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: disconnectInput }, async ({ app, actor, params, body, requestId }) =>
  json(await disconnectService(app, actor, serviceOf(params.service), body.expectedVersion, requestId)),
);
