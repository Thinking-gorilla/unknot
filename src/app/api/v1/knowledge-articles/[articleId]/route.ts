import { json, route } from "@/server/http/route";
import * as knowledge from "@/server/services/knowledge";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await knowledge.getArticle(app, actor, params.articleId)));

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: knowledge.articlePatch }, async ({ app, actor, params, body, requestId }) =>
  json(await knowledge.updateArticle(app, actor, params.articleId, body, requestId)),
);
