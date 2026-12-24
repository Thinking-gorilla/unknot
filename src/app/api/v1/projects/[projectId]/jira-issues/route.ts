import { json, route } from "@/server/http/route";
import { listJiraIssues } from "@/server/services/jira-import";

/** Jira 이슈 가져오기(API 명세 27장). */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params, query }) => json(await listJiraIssues(app, actor, params.projectId, query)));
