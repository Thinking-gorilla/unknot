import { route } from "@/server/http/route";
import { staffEventStream } from "@/server/services/staff-events";

export const runtime = "nodejs";
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, req }) =>
  staffEventStream(app, actor, req),
);
