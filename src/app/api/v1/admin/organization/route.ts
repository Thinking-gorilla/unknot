import { json, route } from "@/server/http/route";
import * as directory from "@/server/services/directory";
import * as teams from "@/server/services/teams";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await directory.getOrganization(app, actor)));
export const PATCH = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: teams.organizationSettingsInput }, async ({ app, actor, body, requestId }) =>
  json(await teams.updateOrganizationSettings(app, actor, body, requestId)),
);
