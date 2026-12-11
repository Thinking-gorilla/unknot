import { z } from "zod";
import { text } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: z.strictObject({ reason: text(500) }) }, async ({ app, actor, params, body, requestId }) =>
  json(await issues.confirmTaskIssueNotCreated(app, actor, params.taskId, body.reason, requestId)),
);
