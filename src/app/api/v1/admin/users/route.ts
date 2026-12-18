import { z } from "zod";
import { json, route } from "@/server/http/route";
import { email, limitOf, password, text, uuid } from "@/server/http/input";
import * as users from "@/server/services/users";

const registration = z.strictObject({
  email,
  name: text(50),
  password,
  role: z.enum(["admin", "agent", "member", "customer_admin", "customer"]),
  customerId: uuid.nullish(),
});

export const POST = route(
  { access: { kind: "session", roles: ["admin"], reauth: true }, body: registration },
  async ({ app, actor, body, requestId }) => json(await users.registerUser(app, actor, body, requestId), 201),
);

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
