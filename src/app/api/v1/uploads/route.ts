import { json, route } from "@/server/http/route";
import * as tickets from "@/server/services/tickets";

export const POST = route(
  { access: { kind: "session", token: ["tickets:write"] }, body: tickets.uploadInput },
  async ({ app, actor, body }) => json(await tickets.createUpload(app, { organizationId: actor.organizationId, userId: actor.userId }, body), 201),
);
