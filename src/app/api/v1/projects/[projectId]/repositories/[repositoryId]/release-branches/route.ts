import { json, route } from "@/server/http/route";
import { branchSettingsInput, listCandidates, saveBranchSettings } from "@/server/services/release-plans";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params, query }) =>
  json(await listCandidates(app, actor, params.projectId, params.repositoryId, query)),
);

export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: branchSettingsInput }, async ({ app, actor, params, body, requestId }) =>
  json(await saveBranchSettings(app, actor, params.projectId, params.repositoryId, body, requestId)),
);
