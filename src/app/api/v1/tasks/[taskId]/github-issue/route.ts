import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

/** 작업의 GitHub 이슈(API 명세 19.5). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await issues.getTaskIssue(app, actor, params.taskId)));

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: issues.issueInput }, async ({ app, actor, params, body, requestId }) => {
  const result = await issues.requestTaskIssue(app, actor, params.taskId, body, requestId);
  return json(result.link, result.created ? 202 : 200);
});
