import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as tokens from "@/server/services/tokens";

export const POST = route(
  { access: { kind: "session", roles: ["admin"], reauth: true }, body: z.strictObject({ name: text(50), scopes: z.array(z.enum(["tickets:read", "tickets:write", "notes:write", "projects:read", "projects:write"])).min(1), expiresAt: z.iso.datetime(), allowMcp: z.boolean().optional() }) },
  async ({ app, actor, params, body, requestId }) =>
    json(await tokens.createServiceToken(app, actor, uuid.safeParse(params.userId).data ?? "00000000-0000-0000-0000-000000000000", body, requestId), 201),
);
