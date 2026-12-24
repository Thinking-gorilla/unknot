import { json, readSignedBody, route } from "@/server/http/route";
import { receiveEmail } from "@/server/services/inbound-mail";

/** 본문 50만 자(UTF-8 로 약 1.5MB)와 첨부 목록을 담는 크기. 서명 머리글이 있을 때만, 이 한도까지만 읽는다. */
const EMAIL_LIMIT = 4 * 1024 * 1024;

/** 메일 수신 웹훅(API 명세 17.1). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, params, req }) => {
  const raw = await readSignedBody(req, "x-unknot-signature", EMAIL_LIMIT);
  const result = await receiveEmail(app, params.mailboxId, raw, req.headers.get("x-unknot-signature"));
  return result.created ? json({ id: result.id }, 202) : json({ id: result.id, duplicate: true });
});
