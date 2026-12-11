import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text } from "@/server/http/input";
import * as invitations from "@/server/services/invitations";

export const POST = route({ access: { kind: "anonymous" }, body: z.strictObject({ token: text(200) }) }, async ({ app, body }) =>
  json(await invitations.lookupInvitation(app, body.token)),
);
