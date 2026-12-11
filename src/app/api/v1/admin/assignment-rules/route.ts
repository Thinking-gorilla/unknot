import { json, route } from "@/server/http/route";
import * as teams from "@/server/services/teams";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await teams.listRules(app, actor)));
export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: teams.rulesInput }, async ({ app, actor, body, requestId }) =>
  json(await teams.setRules(app, actor, body, requestId)),
);
