import { json, route } from "@/server/http/route";
import { receiveEmail } from "@/server/services/inbound-mail";

/** 메일 수신 웹훅(API 명세 17.1). 서명은 파싱 전 원본 바이트로 확인한다. */
export const POST = route({ access: { kind: "public" } }, async ({ app, params, req }) => {
  const raw = new Uint8Array(await req.arrayBuffer());
  const result = await receiveEmail(app, params.mailboxId, raw, req.headers.get("x-unknot-signature"));
  return result.created ? json({ id: result.id }, 202) : json({ id: result.id, duplicate: true });
});
