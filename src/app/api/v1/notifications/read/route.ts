import { noContent, route } from "@/server/http/route";
import * as notifications from "@/server/services/notifications";

export const POST = route({ access: { kind: "session" }, body: notifications.readInput }, async ({ app, actor, body }) => {
  await notifications.markRead(app, actor, body);
  return noContent();
});
