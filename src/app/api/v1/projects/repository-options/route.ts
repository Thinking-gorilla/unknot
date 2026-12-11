import { json, route } from "@/server/http/route";
import * as gh from "@/server/services/github";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await gh.repositoryOptions(app, actor)));
