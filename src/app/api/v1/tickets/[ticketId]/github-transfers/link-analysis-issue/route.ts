import { json, route } from "@/server/http/route";
import { linkAnalysisIssue, linkAnalysisIssueInput } from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: linkAnalysisIssueInput },
  async ({ app, actor, params, body, requestId }) => json(await linkAnalysisIssue(app, actor, params.ticketId, body, requestId)));
