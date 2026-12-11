import { json, route } from "@/server/http/route";
import * as triage from "@/server/services/ai-triage";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) =>
  json(await triage.getTriage(app, actor, params.ticketId)),
);
