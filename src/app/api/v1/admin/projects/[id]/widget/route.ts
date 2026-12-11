import { z } from "zod";
import { json, route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params }) =>
  json(await directory.getWidget(app, actor, uuid.safeParse(params.id).data ?? "00000000-0000-0000-0000-000000000000")),
);
const input = z.strictObject({
  expectedVersion: z.number().int().min(0),
  isActive: z.boolean(),
  allowedOrigins: z.array(z.string().max(300)).max(20),
  formId: uuid.nullish(),
});
export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) =>
  json(await directory.configureWidget(app, actor, uuid.safeParse(params.id).data ?? "00000000-0000-0000-0000-000000000000", body, requestId)),
);
