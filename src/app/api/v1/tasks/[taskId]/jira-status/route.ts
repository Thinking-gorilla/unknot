import { json, route } from "@/server/http/route";
import { taskJiraStatus } from "@/server/services/jira-import";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => json(await taskJiraStatus(app, actor, params.taskId)));
