// 외부용 문서 화면(Swagger UI). 스크립트와 스타일은 앱에 포함한 것만 쓴다(scripts/copy-assets.mjs).
const PAGE = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>unknot 연동 API</title>
<link rel="stylesheet" href="/vendor/swagger/swagger-ui.css">
<link rel="stylesheet" href="/api-docs.css">
</head>
<body>
<div class="notice" role="note">
  <strong>시험 호출은 실제 서버를 부릅니다.</strong>
  이 화면에서 실행한 요청은 실제 데이터를 바꿉니다. 읽기 전용 토큰(<code>tickets:read</code>)으로 먼저 시험하세요.
  넣은 토큰은 이 탭의 메모리에만 있고 새로고침하면 사라집니다.
</div>
<div id="swagger-ui"></div>
<script src="/vendor/swagger/swagger-ui-bundle.js"></script>
<script src="/api-docs.js"></script>
</body>
</html>`;

export function GET() {
  return new Response(PAGE, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      // 이 화면은 같은 출처의 스크립트와 계약 문서만 쓴다.
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
