import { json, route } from "@/server/http/route";
import * as sla from "@/server/services/sla";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await sla.listCalendars(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: sla.calendarInput }, async ({ app, actor, body, requestId }) =>
  json(await sla.createCalendar(app, actor, body, requestId), 201),
);
