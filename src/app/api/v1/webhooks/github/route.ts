import { noContent, readSignedBody, route } from "@/server/http/route";
import { receiveWebhook } from "@/server/services/github";

/** GitHub 은 25MB 를 넘는 웹훅을 보내지 않는다. 서명 머리글이 있을 때만, 이 한도까지만 읽는다. */
const GITHUB_LIMIT = 25 * 1024 * 1024;

/** GitHub 웹훅(API 명세 14.6). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, req }) => {
  const raw = await readSignedBody(req, "x-hub-signature-256", GITHUB_LIMIT);
  const status = await receiveWebhook(app, raw, req.headers);
  return status === 202 ? { status: 202, body: { accepted: true } } : noContent();
});
