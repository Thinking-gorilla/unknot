import { json, route } from "@/server/http/route";
import * as teams from "@/server/services/teams";

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: teams.teamMembersInput }, async ({ app, actor, params, body, requestId }) =>
  json(await teams.setTeamMembers(app, actor, params.teamId, body, requestId)),
);
