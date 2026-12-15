import { route } from "@/server/http/route";
import { directMessageStream } from "@/server/services/direct-message-events";

export const runtime = "nodejs";
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, req }) =>
  directMessageStream(app, actor, req),
);
