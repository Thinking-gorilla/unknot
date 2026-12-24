import { json, route } from "@/server/http/route";
import { myAccounts } from "@/server/services/jira-accounts";

/** 본인의 업무 계정(API 명세 28장). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await myAccounts(app, actor)));
