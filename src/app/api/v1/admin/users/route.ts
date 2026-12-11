import { json, route } from "@/server/http/route";
import { limitOf, uuid } from "@/server/http/input";
import * as users from "@/server/services/users";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(
    await users.listUsers(app, actor, {
      query: query.get("query"),
      role: query.get("role"),
      status: query.get("status"),
      customerId: uuid.safeParse(query.get("customerId")).data ?? null,
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);
