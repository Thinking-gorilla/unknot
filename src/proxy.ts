import { NextResponse, type NextRequest } from "next/server";

/**
 * 화면 응답에 요청마다 다른 nonce 를 넣은 CSP 를 붙인다(API 응답은 대상이 아니다).
 * 스크립트는 nonce 가 있는 것과 그것이 불러온 것만 실행된다. 스타일은 Carbon 이 style 속성을 써서 인라인을 허용한다.
 * 사용 안내서(/manual)는 미리 만든 HTML 이라 nonce 를 넣을 수 없어 대상에서 뺀다. 그 라우트가 자기 CSP 를 붙인다.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  // 첨부는 브라우저가 저장소의 서명 주소로 바로 올린다.
  const storage = process.env.STORAGE_PUBLIC_ORIGIN ?? (process.env.STORAGE_ENDPOINT ? new URL(process.env.STORAGE_ENDPOINT).origin : "");
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src 'self' ${storage}`.trim(),
    // 봇 방지 검증(Cloudflare Turnstile)
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico|vendor|widget.js|api-docs|manual).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
