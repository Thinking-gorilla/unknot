import { json, route } from "@/server/http/route";
import * as inbound from "@/server/services/inbound-mail";

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true } }, async ({ app, actor, params, requestId }) =>
  json(await inbound.rotateMailboxSecret(app, actor, params.mailboxId, requestId)),
);
