import { json, route } from "@/server/http/route";
import { linkKnowledge } from "@/server/services/knowledge";

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => json(await linkKnowledge(app, actor, params.ticketId, params.articleId, true, requestId)));

export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await linkKnowledge(app, actor, params.ticketId, params.articleId, false, requestId)),
);
