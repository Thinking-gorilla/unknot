import { json, route } from "@/server/http/route";
import { decideApproval, decisionInput } from "@/server/services/approvals";

export const POST = route({ access: { kind: "session" }, body: decisionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await decideApproval(app, actor, params.ticketId, body, requestId)),
);
