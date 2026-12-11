import { z } from "zod";
import { json, route } from "@/server/http/route";
import { limitOf, text } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(await directory.listCustomers(app, actor, { query: query.get("query"), active: query.get("active"), limit: limitOf(query), cursor: query.get("cursor") })),
);
export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: z.strictObject({ name: text(100) }) }, async ({ app, actor, body, requestId }) =>
  json(await directory.createCustomer(app, actor, body, requestId), 201),
);
