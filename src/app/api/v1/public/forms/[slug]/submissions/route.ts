import { json, route } from "@/server/http/route";
import * as pub from "@/server/services/public";
import * as tickets from "@/server/services/tickets";

export const POST = route({ access: { kind: "public" }, body: pub.publicSubmissionInput }, async ({ app, params, body, req, source, requestId }) => {
  const result = await pub.submitPublicForm(app, params.slug, body, tickets.idempotencyKeyOf(req.headers), { source, requestId });
  return json(result.body, result.created ? 201 : 200);
});
