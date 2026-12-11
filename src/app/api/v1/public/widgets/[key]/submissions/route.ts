import { json, route } from "@/server/http/route";
import * as pub from "@/server/services/public";
import * as tickets from "@/server/services/tickets";
import { getApp } from "@/server/app";
import { ApiError } from "@/server/http/errors";

export const POST = route({ access: { kind: "public" }, body: pub.widgetSubmissionInput }, async ({ app, params, body, req, source, requestId }) => {
  const origin = req.headers.get("origin");
  const result = await pub.submitWidget(app, params.key, origin, body, tickets.idempotencyKeyOf(req.headers), { source, requestId });
  return json(result.body, result.created ? 201 : 200, pub.widgetCors(origin!));
});

// 사전 요청에는 허용 목록에 있는 출처에만 CORS 머리글을 준다.
export async function OPTIONS(req: Request, segment: { params: Promise<{ key: string }> }) {
  try {
    const { origin } = await pub.resolveWidget(getApp(), (await segment.params).key, req.headers.get("origin"));
    return new Response(null, { status: 204, headers: pub.widgetCors(origin) });
  } catch (error) {
    return new Response(null, { status: error instanceof ApiError ? error.status : 500 });
  }
}
