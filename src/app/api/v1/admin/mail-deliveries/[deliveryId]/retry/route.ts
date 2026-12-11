import { json, route } from "@/server/http/route";
import * as operations from "@/server/services/operations";

export const POST = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params, requestId }) =>
  json(await operations.retryMail(app, actor, params.deliveryId, requestId)),
);
