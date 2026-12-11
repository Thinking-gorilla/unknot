import { noContent, route } from "@/server/http/route";
import * as auth from "@/server/services/auth";

export const POST = route({ access: { kind: "anonymous" } }, async ({ app, req, source, requestId }) =>
  noContent(await auth.logout(app, { headers: req.headers, source, requestId })),
);
