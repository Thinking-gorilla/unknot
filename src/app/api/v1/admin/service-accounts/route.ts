import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as tokens from "@/server/services/tokens";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(await tokens.listServiceAccounts(app, actor, { customerId: uuid.safeParse(query.get("customerId")).data ?? null, status: query.get("status") })),
);
const input = z.strictObject({
  name: text(50),
  role: z.enum(["agent", "member", "customer_admin", "customer"]),
  customerId: uuid.nullish(),
  allCustomers: z.boolean().optional(),
  customerIds: z.array(uuid).max(500).optional(),
});
export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: input }, async ({ app, actor, body, requestId }) =>
  json(await tokens.createServiceAccount(app, actor, body, requestId), 201),
);
