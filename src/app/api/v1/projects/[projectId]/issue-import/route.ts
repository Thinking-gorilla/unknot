import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

/** 이슈 가져오기 범위(API 명세 19.1). 켜면 최초 가져오기를 큐에 넣는다. */
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: issues.importInput }, async ({ app, actor, params, body, requestId }) =>
  json(await issues.setIssueImport(app, actor, params.projectId, body, requestId), 202),
);
