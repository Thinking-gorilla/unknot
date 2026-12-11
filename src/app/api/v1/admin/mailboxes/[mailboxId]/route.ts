import { json, route } from "@/server/http/route";
import * as inbound from "@/server/services/inbound-mail";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: inbound.mailboxPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await inbound.updateMailbox(app, actor, params.mailboxId, body, requestId)),
);
