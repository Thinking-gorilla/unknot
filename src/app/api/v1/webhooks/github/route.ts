import { noContent, route } from "@/server/http/route";
import { receiveWebhook } from "@/server/services/github";

/** GitHub 웹훅(API 명세 14.6). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, req }) => {
  const raw = new Uint8Array(await req.arrayBuffer());
  const status = await receiveWebhook(app, raw, req.headers);
  return status === 202 ? { status: 202, body: { accepted: true } } : noContent();
});
