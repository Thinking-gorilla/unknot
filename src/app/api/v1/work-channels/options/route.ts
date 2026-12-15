import { json, route } from "@/server/http/route";
import { workChannelOptions } from "@/server/services/work-channels";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await workChannelOptions(app.db, actor)));
