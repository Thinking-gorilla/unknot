import { json, route } from "@/server/http/route";
import * as templates from "@/server/services/reply-templates";

/** 답변 템플릿(API 명세 24.2). 세션 전용. */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(await templates.listTemplates(app, actor, { archived: query.get("archived") === "true" })),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: templates.templateInput }, async ({ app, actor, body, requestId }) =>
  json(await templates.createTemplate(app, actor, body, requestId), 201),
);
