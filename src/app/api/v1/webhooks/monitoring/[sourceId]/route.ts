import { json, readSignedBody, route } from "@/server/http/route";
import { receiveAlert } from "@/server/services/monitoring";

/** 알림 한 건의 JSON. 서명 머리글이 있을 때만, 이 한도까지만 읽는다. */
const ALERT_LIMIT = 1024 * 1024;

/** 모니터링 수신 웹훅(API 명세 20.1). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, params, req }) => {
  const raw = await readSignedBody(req, "x-unknot-signature", ALERT_LIMIT);
  const result = await receiveAlert(app, params.sourceId, raw, req.headers.get("x-unknot-signature"));
  return json(result, result.duplicate ? 200 : 202);
});
