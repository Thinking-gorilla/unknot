import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) => json(await directory.listForms(app, actor, query.get("active"))));
const input = z.strictObject({
  slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{2,49}$/),
  name: text(100),
  customerId: uuid.nullish(),
  fixedType: z.enum(["incident", "bug", "service_request", "improvement"]).nullish(),
});
export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, body, requestId }) =>
  json(await directory.createForm(app, actor, body, requestId), 201),
);
