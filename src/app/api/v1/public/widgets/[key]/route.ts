import { json, route } from "@/server/http/route";
import * as pub from "@/server/services/public";
import { getApp } from "@/server/app";
import { ApiError } from "@/server/http/errors";

export const GET = route({ access: { kind: "public", rate: "public_read_source" } }, async ({ app, params, req }) => {
  const origin = req.headers.get("origin");
  return json(await pub.getWidgetConfig(app, params.key, origin), 200, pub.widgetCors(origin!));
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
