import { json, route } from "@/server/http/route";
import { conversationInput, createDirectConversation, directUnreadCount, listDirectConversations } from "@/server/services/direct-messages";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(query.get("summary") === "true" ? await directUnreadCount(app, actor) : await listDirectConversations(app, actor, query)),
);
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: conversationInput }, async ({ app, actor, body }) =>
  json(await createDirectConversation(app, actor, body), 201),
);
