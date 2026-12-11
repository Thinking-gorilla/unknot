import { json, route } from "@/server/http/route";
import * as teams from "@/server/services/teams";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: teams.teamPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await teams.updateTeam(app, actor, params.teamId, body, requestId)),
);
