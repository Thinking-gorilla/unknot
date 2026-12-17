import { json, route } from "@/server/http/route";
import { workReport } from "@/server/services/work-reports";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) => json(await workReport(app, actor, query)));
