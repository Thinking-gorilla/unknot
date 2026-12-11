import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, requestId }) => json(await issues.retryTaskIssue(app, actor, params.taskId, requestId), 202));
