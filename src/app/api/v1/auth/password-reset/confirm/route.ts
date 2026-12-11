import { z } from "zod";
import { noContent, route } from "@/server/http/route";
import { password, text } from "@/server/http/input";
import * as auth from "@/server/services/auth";

const input = z.strictObject({ token: text(200), newPassword: password });
export const POST = route({ access: { kind: "anonymous" }, body: input }, async ({ app, body, req, source, requestId }) => {
  await auth.confirmPasswordReset(app, body, { headers: req.headers, source, requestId });
  return noContent();
});
