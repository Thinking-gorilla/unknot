/**
 * 로그인 뒤 돌아갈 주소(`next`)를 같은 사이트의 화면 경로로만 좁힌다.
 *
 * 글자만 보고 "/" 로 시작하는지 확인하면 브라우저가 다르게 읽는 값이 새어 나간다.
 * 예: `/\evil.com` 은 브라우저가 `//evil.com` 으로 읽고, 탭·줄바꿈은 주소에서 지워진다.
 * 그래서 브라우저와 같은 방식(URL)으로 풀어 본 뒤 출처가 같은 것만 받는다.
 *
 * 돌려주는 값은 풀어 낸 경로 + 질의 + 해시다. 받을 수 없으면 null.
 */
export function safeNextPath(next: string | null | undefined, origin: string): string | null {
  if (!next || !next.startsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(next, origin);
  } catch {
    return null;
  }
  if (url.origin !== new URL(origin).origin) return null;
  // API 주소는 화면이 아니다. 로그인 직후 GET 으로 열 이유가 없다.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return null;
  // 풀어 낸 경로가 다시 다른 출처로 읽히지 않는지 한 번 더 본다.
  if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}
