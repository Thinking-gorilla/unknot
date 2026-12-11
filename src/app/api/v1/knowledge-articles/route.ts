import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as knowledge from "@/server/services/knowledge";

/** 지식 문서(API 명세 20.4). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(
    await knowledge.listArticles(app, actor, {
      q: query.get("q"),
      audience: query.get("audience"),
      status: query.get("status"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: knowledge.articleInput }, async ({ app, actor, body, requestId }) => json(await knowledge.createArticle(app, actor, body, requestId), 201));
