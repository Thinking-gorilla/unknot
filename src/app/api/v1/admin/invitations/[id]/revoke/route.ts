import { noContent, route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as invitations from "@/server/services/invitations";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => {
  await invitations.revokeInvitation(app, actor, uuid.safeParse(params.id).data ?? "00000000-0000-0000-0000-000000000000", requestId);
  return noContent();
});
