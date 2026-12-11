import { json, route } from "@/server/http/route";
import * as issues from "@/server/services/task-issues";

/** GitHub 계정과 사용자 대응(API 명세 19.5). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await issues.listAccounts(app, actor)));

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: issues.accountsInput }, async ({ app, actor, body, requestId }) =>
  json(await issues.replaceAccounts(app, actor, body, requestId)),
);
