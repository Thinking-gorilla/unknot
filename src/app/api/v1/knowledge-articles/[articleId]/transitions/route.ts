import { json, route } from "@/server/http/route";
import * as knowledge from "@/server/services/knowledge";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: knowledge.transitionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await knowledge.transitionArticle(app, actor, params.articleId, body, requestId)),
);
