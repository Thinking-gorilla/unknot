import { json, route } from "@/server/http/route";
import { automationRulePatch, saveOpsAutomation } from "@/server/services/ops-automation";

export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: automationRulePatch }, async ({ app, actor, body, params, requestId }) => {
  const { expectedVersion, ...fields } = body;
  return json(await saveOpsAutomation(app, actor, fields, requestId, { id: params.ruleId, expectedVersion }));
});
