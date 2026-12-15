import { json, route } from "@/server/http/route";
import { renderTemplate } from "@/server/services/reply-templates";

/** 그 티켓의 값으로 채운 템플릿 본문(API 명세 24.2). 저장하지 않는다. */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) =>
  json(await renderTemplate(app, actor, params.ticketId, params.id)),
);
