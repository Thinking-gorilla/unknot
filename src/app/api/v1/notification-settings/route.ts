import { json, route } from "@/server/http/route";
import * as notifications from "@/server/services/notifications";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await notifications.getSettings(app, actor)));
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: notifications.settingsInput }, async ({ app, actor, body }) =>
  json(await notifications.saveSettings(app, actor, body)),
);
