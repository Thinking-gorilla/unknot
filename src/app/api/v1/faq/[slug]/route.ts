import { json, route } from "@/server/http/route";
import { getFaq } from "@/server/services/knowledge";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => json(await getFaq(app, actor, params.slug)));
