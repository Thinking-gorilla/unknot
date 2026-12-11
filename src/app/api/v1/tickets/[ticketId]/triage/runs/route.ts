import { json, route } from "@/server/http/route";
import * as triage from "@/server/services/ai-triage";
import { idempotencyKeyOf } from "@/server/services/tickets";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, req }) => {
  const result = await triage.requestTriage(app, actor, params.ticketId, idempotencyKeyOf(req.headers));
  return json(result.run, result.created ? 202 : 200);
});
