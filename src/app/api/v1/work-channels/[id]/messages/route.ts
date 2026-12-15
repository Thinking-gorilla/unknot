import type { Role } from "@/server/db/schema";
import { json, noContent, route } from "@/server/http/route";
import { messageInput, messageUpdate, postWorkChannelMessage, updateWorkChannelMessage, workChannelTimeline } from "@/server/services/work-channels";

const access = { kind: "session" as const, roles: ["admin", "agent"] as Role[] };
export const GET = route({ access }, async ({ app, actor, params, query }) => json(await workChannelTimeline(app, actor, params.id, query)));
export const POST = route({ access, body: messageInput }, async ({ app, actor, params, body }) => json(await postWorkChannelMessage(app, actor, params.id, body), 201));
export const PATCH = route({ access, body: messageUpdate }, async ({ app, actor, params, body }) => {
  await updateWorkChannelMessage(app, actor, params.id, body);
  return noContent();
});
