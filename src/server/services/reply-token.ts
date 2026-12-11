import { createHmac } from "node:crypto";
import { sha256 } from "../security/keys";

/**
 * 티켓별 회신 토큰(코드·상태 정의서 13.5). 서버 비밀값과 티켓 식별값으로 만들어 원문은 저장하지 않고,
 * DB에는 해시만 둔다. 메일 렌더러와 수신 워커가 같은 함수를 쓴다.
 */
export const replyTokenOf = (secret: string, ticketPublicId: string) => createHmac("sha256", secret).update(`reply:${ticketPublicId}`).digest("base64url").slice(0, 32);

export const replyTokenHash = (token: string) => sha256(token);

/** 받는 주소 목록에서 `reply+토큰@` 형태의 토큰을 찾는다. */
export function replyTokenIn(addresses: string[]) {
  for (const address of addresses) {
    const match = /^reply\+([A-Za-z0-9_-]{16,64})@/i.exec(address.trim());
    if (match) return match[1];
  }
  return null;
}

/** 메일함 웹훅 서명 비밀값(코드·상태 정의서 13.1). 세대를 올리면 이전 값은 무효다. */
export const mailboxSecretOf = (secret: string, mailboxPublicId: string, version: number) =>
  createHmac("sha256", secret).update(`mailbox:${mailboxPublicId}:${version}`).digest("base64url");
