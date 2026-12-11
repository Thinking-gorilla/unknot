import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

const input = z.strictObject({
  name: text(100).optional(),
  isActive: z.boolean().optional(),
  aiTriageEnabled: z.boolean().optional(),
  waitingCloseDays: z.number().int().min(2).max(90).nullable().optional(),
});
export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) =>
  json(await directory.updateCustomer(app, actor, uuid.safeParse(params.customerId).data ?? "00000000-0000-0000-0000-000000000000", body, requestId)),
);
