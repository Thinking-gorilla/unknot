import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as monitoring from "@/server/services/monitoring";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params, query }) =>
  json(await monitoring.sourceEvents(app, actor, params.sourceId, { limit: limitOf(query), cursor: query.get("cursor") })),
);
