import { json, route } from "@/server/http/route";
import * as ops from "@/server/services/ticket-ops";

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: ops.timeEntryPatch }, async ({ app, actor, params, body, requestId }) =>
  json(await ops.changeTimeEntry(app, actor, params.entryId, { patch: body }, requestId)),
);
