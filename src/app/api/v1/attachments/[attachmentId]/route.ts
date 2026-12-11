import { route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as tickets from "@/server/services/tickets";

export const GET = route({ access: { kind: "session", token: ["tickets:read"] } }, async ({ app, actor, params }) => {
  const url = await tickets.attachmentUrl(app, actor, uuid.safeParse(params.attachmentId).data ?? "00000000-0000-0000-0000-000000000000");
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
});
