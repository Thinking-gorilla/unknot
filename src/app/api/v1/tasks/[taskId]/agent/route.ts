import { json, route } from "@/server/http/route";
import { agentInput, agentView, requestAgent } from "@/server/services/local-agents";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } },
  async ({ app, actor, params }) => json(await agentView(app, actor, params.taskId)));

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: agentInput },
  async ({ app, actor, params, body, requestId }) => json(await requestAgent(app, actor, params.taskId, body, requestId)));
