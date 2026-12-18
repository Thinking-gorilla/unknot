import { json, route } from "@/server/http/route";
import { listOpsAutomation, newAutomationRule, saveOpsAutomation } from "@/server/services/ops-automation";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) =>
  json(await listOpsAutomation(app, actor)),
);

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: newAutomationRule }, async ({ app, actor, body, requestId }) =>
  json(await saveOpsAutomation(app, actor, body, requestId), 201),
);
