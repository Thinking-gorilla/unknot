import { z } from "zod";
import { json, route } from "@/server/http/route";
import { password, text } from "@/server/http/input";
import * as tokens from "@/server/services/tokens";
import * as auth from "@/server/services/auth";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await tokens.listMyTokens(app, actor)));

const input = z.strictObject({
  name: text(50),
  scopes: z.array(z.enum(["tickets:read", "tickets:write", "notes:write", "projects:read", "projects:write"])).min(1),
  expiresAt: z.iso.datetime(),
  allowMcp: z.boolean().optional(),
  currentPassword: password,
});
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: input }, async ({ app, actor, body, req, source, requestId }) => {
  const { currentPassword, ...token } = body;
  // 발급할 때마다 비밀번호를 다시 확인한다.
  await auth.reauthenticate(app, actor, { currentPassword }, { headers: req.headers, source, requestId });
  return json(await tokens.createPersonalToken(app, actor, token, requestId), 201);
});
