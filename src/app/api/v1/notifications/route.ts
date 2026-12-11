import { json, route } from "@/server/http/route";
import { limitOf } from "@/server/http/input";
import * as notifications from "@/server/services/notifications";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) =>
  json(await notifications.listNotifications(app, actor, { unread: query.get("unread") === "true", limit: limitOf(query), cursor: query.get("cursor") })),
);
