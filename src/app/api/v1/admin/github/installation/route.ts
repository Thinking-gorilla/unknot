import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await gh.installationView(app, actor)));
