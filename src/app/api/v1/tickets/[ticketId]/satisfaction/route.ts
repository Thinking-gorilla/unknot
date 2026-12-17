import { json, route } from "@/server/http/route";
import { satisfactionInput, submitSatisfaction } from "@/server/services/ticket-ops";

export const POST = route({ access: { kind: "session", roles: ["customer", "customer_admin", "member"] }, body: satisfactionInput },
  async ({ app, actor, params, body, requestId }) => json(await submitSatisfaction(app, actor, params.ticketId, body, requestId)));
