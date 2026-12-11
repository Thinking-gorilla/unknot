import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => {
  const result = await gh.retryTransfer(app, actor, params.ticketId, params.transferId, requestId);
  return json(result.transfer, result.accepted ? 202 : 200);
});
