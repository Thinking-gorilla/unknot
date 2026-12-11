import { z } from "zod";
import { json, route } from "@/server/http/route";
import { password, text } from "@/server/http/input";
import * as invitations from "@/server/services/invitations";

const input = z.strictObject({ token: text(200), name: text(50), password });
export const POST = route({ access: { kind: "anonymous" }, body: input }, async ({ app, body, req, source, requestId }) => {
  const result = await invitations.acceptInvitation(app, body, { headers: req.headers, source, requestId });
  return json(result.body, 201, result.headers);
});
