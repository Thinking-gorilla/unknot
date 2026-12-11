import { json, route } from "@/server/http/route";
import { limitOf } from "@/server/http/input";
import * as inbound from "@/server/services/inbound-mail";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(await inbound.listInbound(app, actor, { status: query.get("status"), mailbox: query.get("mailbox"), limit: limitOf(query), cursor: query.get("cursor") })),
);
