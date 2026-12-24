import { json, route } from "@/server/http/route";
import { importInput, importJiraIssues } from "@/server/services/jira-import";

export const POST = route({ access: { kind: "session" }, body: importInput }, async ({ app, actor, params, body, requestId }) =>
  json(await importJiraIssues(app, actor, params.projectId, body, requestId)),
);
