import { getApp } from "@/server/app";
import { buildOpenApi } from "@/server/openapi/registry";

/**
 * 계약 문서의 버전. 경로 접두사 /api/v1 의 계약 번호다. 로그인 없이 읽는 문서라 배포한 코드 버전(BUILD_ID)은
 * 싣지 않는다. 어느 빌드가 떠 있는지는 상태 확인 토큰이 있는 /health 로만 본다.
 */
const CONTRACT_VERSION = "1";

// 외부용 계약 문서(API 명세 10.5). 로그인 없이 읽는다. 경로와 필드 이름만 있고 데이터는 없다.
export function GET() {
  const { env } = getApp();
  return Response.json(buildOpenApi({ version: CONTRACT_VERSION, serverUrl: `${env.APP_URL}/api/v1` }), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
