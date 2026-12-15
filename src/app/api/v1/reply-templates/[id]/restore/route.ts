import { json, route } from "@/server/http/route";
import { archiveTemplate } from "@/server/services/reply-templates";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) =>
  json(await archiveTemplate(app, actor, params.id, false, requestId)),
);
