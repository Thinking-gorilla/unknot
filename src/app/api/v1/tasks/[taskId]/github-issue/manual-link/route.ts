import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: issues.manualLinkInput }, async ({ app, actor, params, body, requestId }) =>
  json(await issues.manualLinkTaskIssue(app, actor, params.taskId, body, requestId)),
);
