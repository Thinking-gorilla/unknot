import { json, route } from "@/server/http/route";
import { workChannelPeople } from "@/server/services/work-channels";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await workChannelPeople(app, actor, params.id, query)),
);
