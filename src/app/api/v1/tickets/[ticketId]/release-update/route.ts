import { json, route } from "@/server/http/route";
import { publishReleaseUpdate, releaseUpdateInput } from "@/server/services/ticket-release-updates";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: releaseUpdateInput }, async ({ app, actor, params, body, requestId }) =>
  json(await publishReleaseUpdate(app, actor, params.ticketId, body, requestId)),
);
