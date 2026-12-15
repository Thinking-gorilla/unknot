import { json, route } from "@/server/http/route";
import { projectReleaseGroups } from "@/server/services/release-plans";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await projectReleaseGroups(app, actor, params.projectId, query.get("cursor"))),
);
