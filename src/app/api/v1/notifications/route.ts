import { z } from "zod";
import { json, route } from "@/server/http/route";
import { limitOf, parseInput } from "@/server/http/input";
import * as notifications from "@/server/services/notifications";

const filter = z.object({ intakeSince: z.iso.datetime().optional() });

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) => {
  const { intakeSince } = parseInput(filter, { intakeSince: query.get("intakeSince") ?? undefined });
  return json(await notifications.listNotifications(app, actor, { unread: query.get("unread") === "true", limit: limitOf(query), cursor: query.get("cursor"), intakeSince }));
});
