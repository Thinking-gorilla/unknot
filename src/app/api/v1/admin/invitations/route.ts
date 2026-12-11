import { z } from "zod";
import { json, route } from "@/server/http/route";
import { email, limitOf, uuid } from "@/server/http/input";
import * as invitations from "@/server/services/invitations";

const input = z.strictObject({ email, role: z.enum(["admin", "agent", "member", "customer_admin", "customer"]), customerId: uuid.nullish(), teamId: uuid.nullish() });
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: input }, async ({ app, actor, body, requestId }) =>
  json(await invitations.createInvitation(app, actor, body, requestId), 201),
);
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(await invitations.listInvitations(app, actor, { state: query.get("state"), limit: limitOf(query), cursor: query.get("cursor") })),
);
