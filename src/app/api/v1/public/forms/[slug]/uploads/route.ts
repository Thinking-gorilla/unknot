import { json, route } from "@/server/http/route";
import * as pub from "@/server/services/public";
import * as tickets from "@/server/services/tickets";

export const POST = route({ access: { kind: "public" }, body: tickets.uploadInput }, async ({ app, params, body, source, requestId }) =>
  json(await pub.createPublicUpload(app, params.slug, body, { source, requestId }), 201),
);
