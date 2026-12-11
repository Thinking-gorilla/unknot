import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await ops.decideDraft(app, actor, params.draftId, "discard", undefined, requestId)),
);
