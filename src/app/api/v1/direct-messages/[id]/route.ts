import { json, noContent, route } from "@/server/http/route";
import { directMessageInput, directReadInput, directTimeline, readDirectConversation, sendDirectMessage } from "@/server/services/direct-messages";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await directTimeline(app, actor, params.id, query)),
);
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: directMessageInput }, async ({ app, actor, params, body }) =>
  json(await sendDirectMessage(app, actor, params.id, body), 201),
);
export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: directReadInput }, async ({ app, actor, params, body }) => {
  await readDirectConversation(app, actor, params.id, body);
  return noContent();
});
