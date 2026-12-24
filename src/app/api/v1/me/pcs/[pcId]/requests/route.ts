import { json, route } from "@/server/http/route";
import { pcInput, requestPc } from "@/server/services/local-pcs";

/** 본인 PC에 폴더 찾기·등록·해제를 요청한다(API 명세 30장). */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: pcInput },
  async ({ app, actor, params, body, requestId }) => json(await requestPc(app, actor, params.pcId, body, requestId)));
