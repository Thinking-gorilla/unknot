import { json, route } from "@/server/http/route";
import { receiveAlert } from "@/server/services/monitoring";

/** 모니터링 수신 웹훅(API 명세 20.1). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, params, req }) => {
  const raw = new Uint8Array(await req.arrayBuffer());
  const result = await receiveAlert(app, params.sourceId, raw, req.headers.get("x-unknot-signature"));
  return json(result, result.duplicate ? 200 : 202);
});
