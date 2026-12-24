import { json, route } from "@/server/http/route";
import { myIssues } from "@/server/services/my-work";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await myIssues(app, actor)));
