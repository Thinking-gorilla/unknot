import { json, route } from "@/server/http/route";
import * as tickets from "@/server/services/tickets";

export const GET = route({ access: { kind: "session", token: ["tickets:read", "tickets:write"] } }, async ({ app, actor }) =>
  json(await tickets.ticketOptions(app, actor)),
);
