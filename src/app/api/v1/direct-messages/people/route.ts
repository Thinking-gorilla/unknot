import { json, route } from "@/server/http/route";
import { directPeople } from "@/server/services/direct-messages";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(await directPeople(app, actor, query)),
);
