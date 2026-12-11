import { json, route } from "@/server/http/route";
import { csv } from "@/server/http/input";
import { queueSummary } from "@/server/services/dashboard";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"], token: ["tickets:read"] } }, async ({ app, actor, query }) =>
  json(await queueSummary(app, actor, { team: query.get("team"), customer: query.get("customer"), type: csv(query, "type") })),
);
