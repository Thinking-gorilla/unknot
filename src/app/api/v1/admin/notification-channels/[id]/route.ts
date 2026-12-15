import { json, requireReauth, route } from "@/server/http/route";
import * as channels from "@/server/services/channels";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: channels.channelPatch }, async ({ app, actor, params, body, requestId }) => {
  // 받는 주소를 바꾸는 것은 등록과 같은 무게다.
  if (body.url !== undefined) requireReauth(app, actor);
  return json(await channels.updateChannel(app, actor, params.id, body, requestId));
});
