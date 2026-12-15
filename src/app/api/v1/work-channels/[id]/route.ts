import { noContent, route } from "@/server/http/route";
import { channelUpdate, updateWorkChannel } from "@/server/services/work-channels";

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: channelUpdate }, async ({ app, actor, params, body, requestId }) => {
  await updateWorkChannel(app, actor, params.id, body, requestId);
  return noContent();
});
