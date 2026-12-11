import { json, route } from "@/server/http/route";
import { limitOf, uuid } from "@/server/http/input";
import * as tokens from "@/server/services/tokens";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(
    await tokens.listAllTokens(app, actor, {
      userId: uuid.safeParse(query.get("userId")).data ?? null,
      state: query.get("state"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);
