import { json, route } from "@/server/http/route";
import { limitOf } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(await directory.listMailDeliveries(app, actor, { status: query.get("status"), kind: query.get("kind"), limit: limitOf(query), cursor: query.get("cursor") })),
);
