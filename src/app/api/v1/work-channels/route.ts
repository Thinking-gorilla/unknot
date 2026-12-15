import { json, route } from "@/server/http/route";
import { channelInput, createWorkChannel, listWorkChannels } from "@/server/services/work-channels";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(await listWorkChannels(app, actor, query.get("summary") === "true")),
);
export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: channelInput }, async ({ app, actor, body, requestId }) =>
  json(await createWorkChannel(app, actor, body, requestId), 201),
);
