import { json, route } from "@/server/http/route";
import * as sla from "@/server/services/sla";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await sla.listPolicies(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: sla.policyInput }, async ({ app, actor, body, requestId }) =>
  json(await sla.createPolicy(app, actor, body, requestId), 201),
);
