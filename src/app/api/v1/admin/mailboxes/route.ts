import { json, route } from "@/server/http/route";
import * as inbound from "@/server/services/inbound-mail";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await inbound.listMailboxes(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: inbound.mailboxInput }, async ({ app, actor, body, requestId }) =>
  json(await inbound.createMailbox(app, actor, body, requestId), 201),
);
