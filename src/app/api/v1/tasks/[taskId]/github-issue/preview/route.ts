import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) => json(await issues.previewTaskIssue(app, actor, params.taskId, query.get("repositoryId"))));
