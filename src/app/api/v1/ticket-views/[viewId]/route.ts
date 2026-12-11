import { json, noContent, route } from "@/server/http/route";
import * as views from "@/server/services/ticket-views";

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: views.viewPatch }, async ({ app, actor, params, body }) => json(await views.updateView(app, actor, params.viewId, body)));

export const DELETE = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => {
  await views.deleteView(app, actor, params.viewId);
  return noContent();
});
