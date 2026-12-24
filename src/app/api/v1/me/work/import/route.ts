import { json, route } from "@/server/http/route";
import { importMyIssues, myImportInput } from "@/server/services/my-work";

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: myImportInput }, async ({ app, actor, body, requestId }) =>
  json(await importMyIssues(app, actor, body, requestId)),
);
