import { json, route } from "@/server/http/route";
import { descriptionInput, fillJiraDescription } from "@/server/services/jira-import";

/** 비어 있는 작업 설명을 연결된 Jira 이슈의 설명으로 채운다(API 명세 27장). */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: descriptionInput }, async ({ app, actor, params, body, requestId }) =>
  json(await fillJiraDescription(app, actor, params.taskId, body, requestId)),
);
