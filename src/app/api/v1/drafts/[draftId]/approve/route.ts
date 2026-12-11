import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: ops.approveDraftInput }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.decideDraft(app, actor, params.draftId, "approve", body.body, requestId)),
);
