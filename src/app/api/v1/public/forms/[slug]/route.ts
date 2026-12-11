import { json, route } from "@/server/http/route";
import * as pub from "@/server/services/public";

export const GET = route({ access: { kind: "public", rate: "public_read_source" } }, async ({ app, params }) => json(await pub.getPublicForm(app, params.slug)));
