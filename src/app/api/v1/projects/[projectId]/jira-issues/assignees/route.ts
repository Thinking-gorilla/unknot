import { json, route } from "@/server/http/route";
import { listJiraAssignees } from "@/server/services/jira-import";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => json(await listJiraAssignees(app, actor, params.projectId)));
