import { route } from "@/server/http/route";
import * as gh from "@/server/services/github";

/** GitHub 설치 뒤 복귀(API 명세 14.2). 결과와 상관없이 운영 설정 화면으로 돌려보낸다. */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query, requestId }) => {
  const result = await gh.completeSetup(app, actor, query, requestId);
  const to = new URL("/admin/settings", app.env.APP_URL);
  to.searchParams.set("tab", "services");
  if (result === "connected") to.searchParams.set("github", "connected");
  else {
    to.searchParams.set("github", "failed");
    to.searchParams.set("reason", result);
  }
  // Response.redirect 의 머리글은 바꿀 수 없어 요청 ID를 붙이지 못한다.
  return new Response(null, { status: 302, headers: { location: to.toString(), "cache-control": "no-store" } });
});
