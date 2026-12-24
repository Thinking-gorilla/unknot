import { json, route } from "@/server/http/route";
import { checkService, serviceOf } from "@/server/services/service-connections";

export const POST = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params }) => json(await checkService(app, actor, serviceOf(params.service))));
