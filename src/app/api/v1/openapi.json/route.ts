import { getApp } from "@/server/app";
import { buildOpenApi } from "@/server/openapi/registry";

// 외부용 계약 문서(API 명세 10.5). 로그인 없이 읽는다. 경로와 필드 이름만 있고 데이터는 없다.
export function GET() {
  const { env } = getApp();
  return Response.json(buildOpenApi({ version: env.BUILD_ID, serverUrl: `${env.APP_URL}/api/v1` }), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
