import { z } from "zod";
import { noContent, route } from "@/server/http/route";
import { password } from "@/server/http/input";
import * as auth from "@/server/services/auth";

const input = z.strictObject({ currentPassword: password, newPassword: password });
export const POST = route({ access: { kind: "session" }, body: input }, async ({ app, actor, body, req, source, requestId }) =>
  noContent(await auth.changePassword(app, actor, body, { headers: req.headers, source, requestId })),
);
