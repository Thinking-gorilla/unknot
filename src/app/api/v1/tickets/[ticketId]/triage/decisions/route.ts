import { json, route } from "@/server/http/route";
import * as triage from "@/server/services/ai-triage";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: triage.decisionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await triage.decideTriage(app, actor, params.ticketId, body, requestId)),
);
