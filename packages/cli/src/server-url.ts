import { CliError, EXIT } from "./errors.js";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/**
 * 토큰을 보낼 서버 주소를 확인하고 끝의 `/`를 뗀다.
 * HTTPS만 받는다. 평문 HTTP는 이 PC 안의 주소(localhost)일 때만 허용한다. 주소에 계정·질의·조각을 넣을 수 없다.
 */
export function checkServer(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError("서버 주소를 확인하세요. 예: https://unknot.example.com", EXIT.request);
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOCAL.includes(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) {
    throw new CliError("HTTPS 또는 로컬 서버(http://localhost) 주소를 지정하세요. 토큰을 평문으로 보내지 않습니다.", EXIT.request);
  }
  return value.replace(/\/+$/, "");
}
