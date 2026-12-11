import { z } from "zod";
import { route } from "@/server/http/route";
import { email } from "@/server/http/input";
import * as auth from "@/server/services/auth";

export const POST = route({ access: { kind: "anonymous" }, body: z.strictObject({ email }) }, async ({ app, body, req, source, requestId }) => {
  await auth.requestPasswordReset(app, body, { headers: req.headers, source, requestId });
  return { status: 202 };
});
