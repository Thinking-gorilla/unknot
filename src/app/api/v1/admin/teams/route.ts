import { json, route } from "@/server/http/route";
import * as teams from "@/server/services/teams";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) => json(await teams.listTeams(app, actor, query.get("active"))));
export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: teams.teamInput }, async ({ app, actor, body, requestId }) =>
  json(await teams.createTeam(app, actor, body, requestId), 201),
);
