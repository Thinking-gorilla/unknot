import { noContent, route } from "@/server/http/route";
import { removeRelation } from "@/server/services/relations";

export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => {
  await removeRelation(app, actor, params.ticketId, params.relationId, requestId);
  return noContent();
});
