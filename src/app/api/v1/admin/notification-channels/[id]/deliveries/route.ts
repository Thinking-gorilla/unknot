import { json, route } from "@/server/http/route";
import { listChannelDeliveries } from "@/server/services/channels";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params, query }) =>
  json(await listChannelDeliveries(app, actor, params.id, Number(query.get("limit")) || 20)),
);
