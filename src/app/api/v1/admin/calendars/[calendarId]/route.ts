import { json, route } from "@/server/http/route";
import * as sla from "@/server/services/sla";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: sla.calendarPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await sla.updateCalendar(app, actor, params.calendarId, body, requestId)),
);
