import { json, route } from "@/server/http/route";
import * as auth from "@/server/services/auth";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor }) => json(await auth.sessionInfo(app, actor)));
