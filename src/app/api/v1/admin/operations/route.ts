import { json, route } from "@/server/http/route";
import * as operations from "@/server/services/operations";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await operations.operationsOverview(app, actor)));
