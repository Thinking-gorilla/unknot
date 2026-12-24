import { json, route } from "@/server/http/route";
import { listJiraProjects } from "@/server/services/service-connections";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await listJiraProjects(app, actor)));
