import { json, route } from "@/server/http/route";
import { listFaq } from "@/server/services/knowledge";

/** 공개 FAQ(API 명세 20.5). 로그인한 모든 역할이 같은 조직의 게시된 공개 문서만 본다. */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) => json(await listFaq(app, actor, query.get("q"))));
