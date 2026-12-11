import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 컨테이너 실행용: node_modules 없이 도는 .next/standalone 을 만든다.
  output: "standalone",
  // 사용 안내서는 로그인 확인 뒤 라우트가 읽어 내보낸다(src/app/manual). 배포 묶음에는 화면·그림·스타일만 넣고 생성기(_src)와 README 는 넣지 않는다.
  outputFileTracingIncludes: {
    "/manual/\\[\\[\\.\\.\\.path\\]\\]": ["./docs/사용자매뉴얼/*.html", "./docs/사용자매뉴얼/assets/**/*", "./docs/사용자매뉴얼/images/**/*", "./docs/사용자매뉴얼/lessons/**/*"],
  },
  // 라우트가 읽는 폴더를 통째로 따라 들어오는 생성기와 README 를 뺀다.
  outputFileTracingExcludes: {
    "/*": ["./docs/사용자매뉴얼/_src/**", "./docs/사용자매뉴얼/README.md"],
  },
  // 배포마다 바뀌는 값. 웹·워커의 BUILD_ID와 같게 둔다(인프라설계서 01 6.3).
  deploymentId: process.env.BUILD_ID && process.env.BUILD_ID !== "local" ? process.env.BUILD_ID : undefined,
  // cacheComponents(부분 사전 렌더링)는 켜지 않는다. 화면마다 nonce 가 다른 CSP 를 쓰는데(src/proxy.ts),
  // 미리 만들어 둔 화면 틀의 스크립트에는 nonce 를 넣을 수 없다. unknot 의 화면은 모두 로그인한 사람마다 달라 미리 만들 것도 없다.
  // 모든 응답에 붙이는 보안 머리글. 스크립트 출처를 제한하는 CSP는 화면이 생기는 M1에서 더한다(API 명세 2.8).
  headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
      },
    },
  },
};

export default nextConfig;
