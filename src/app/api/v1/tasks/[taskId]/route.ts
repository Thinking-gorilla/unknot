import { json, route } from "@/server/http/route";
import * as projects from "@/server/services/projects";
import { prepareWork } from "@/server/services/task-work";

export const GET = route({ access: { kind: "session", token: ["projects:read"] } }, async ({ app, actor, params }) => json(await projects.getTask(app, actor, params.taskId)));
export const PATCH = route({ access: { kind: "session", token: ["projects:write"] }, body: projects.taskPatch }, async ({ app, actor, params, body, requestId }) => {
  // 외부 조회(PR 상태)는 작업을 잠그는 거래 밖에서 먼저 한다.
  await prepareWork(app, actor, params.taskId, body.expectedVersion, body.work);
  return json(await projects.updateTask(app, actor, params.taskId, body, requestId));
});
