import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

const input = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(100).optional(),
  customerId: uuid.nullish(),
  fixedType: z.enum(["incident", "bug", "service_request", "improvement"]).nullish(),
  isActive: z.boolean().optional(),
});
export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) =>
  json(await directory.updateForm(app, actor, uuid.safeParse(params.formId).data ?? "00000000-0000-0000-0000-000000000000", body, requestId)),
);
