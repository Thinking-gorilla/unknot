import { json, route } from "@/server/http/route";
import { approvalRequestInput, requestApproval } from "@/server/services/approvals";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: approvalRequestInput }, async ({ app, actor, params, body, requestId }) =>
  json(await requestApproval(app, actor, params.ticketId, body.summary, requestId), 201),
);
