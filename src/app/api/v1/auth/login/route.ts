import { z } from "zod";
import { json, route } from "@/server/http/route";
import { email, password } from "@/server/http/input";
import * as auth from "@/server/services/auth";

export const POST = route({ access: { kind: "anonymous" }, body: z.strictObject({ email, password }) }, async ({ app, body, req, source, requestId }) => {
  const result = await auth.login(app, body, { headers: req.headers, source, requestId });
  return json(result.body, 200, result.headers);
});
