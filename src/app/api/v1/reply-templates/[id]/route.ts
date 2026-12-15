import { json, route } from "@/server/http/route";
import * as templates from "@/server/services/reply-templates";

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: templates.templatePatch }, async ({ app, actor, params, body, requestId }) =>
  json(await templates.updateTemplate(app, actor, params.id, body, requestId)),
);
