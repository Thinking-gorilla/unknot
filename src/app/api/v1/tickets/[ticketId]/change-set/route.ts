import { json, route } from "@/server/http/route";
import * as v from "@/server/services/verification";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await v.getChangeSet(app, actor, params.ticketId)));
