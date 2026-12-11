import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const POST = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await gh.syncInstallation(app, actor)));
