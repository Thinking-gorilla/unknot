import { z } from "zod";
import { json, route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as users from "@/server/services/users";

export const PUT = route(
  { access: { kind: "session", roles: ["admin"], reauth: true }, body: z.strictObject({ customerIds: z.array(uuid).max(500), allCustomers: z.boolean().optional() }) },
  async ({ app, actor, params, body, requestId }) =>
    json(await users.setCustomerAccess(app, actor, uuid.safeParse(params.userId).data ?? "00000000-0000-0000-0000-000000000000", body.customerIds, requestId, body.allCustomers)),
);
