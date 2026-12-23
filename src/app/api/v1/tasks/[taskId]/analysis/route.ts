import { json, route } from "@/server/http/route";
import { analysisInput, analyzeTask } from "@/server/services/task-analysis";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: analysisInput },
  async ({ app, actor, params, body, requestId }) => json(await analyzeTask(app, actor, params.taskId, body, requestId)));
