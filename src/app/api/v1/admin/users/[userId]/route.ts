import { z } from "zod";
import { json, requireReauth, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as users from "@/server/services/users";

const input = z.strictObject({
  role: z.enum(["admin", "agent", "member", "customer_admin", "customer"]).optional(),
  customerId: uuid.nullish(),
  allCustomers: z.boolean().optional(),
  status: z.enum(["active", "inactive"]).optional(),
  name: text(50).optional(),
});
export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) => {
  // 역할·고객사 범위 변경은 최근에 다시 인증한 세션만 한다.
  if (body.role !== undefined || body.customerId !== undefined || body.allCustomers !== undefined) requireReauth(app, actor);
  return json(await users.updateUser(app, actor, uuid.safeParse(params.userId).data ?? "00000000-0000-0000-0000-000000000000", body, requestId));
});
