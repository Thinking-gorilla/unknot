import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 컨테이너 실행용: node_modules 없이 도는 .next/standalone 을 만든다.
  output: "standalone",
  // 배포마다 바뀌는 값. 웹·워커의 BUILD_ID와 같게 둔다(인프라설계서 01 6.3).
  deploymentId: process.env.BUILD_ID && process.env.BUILD_ID !== "local" ? process.env.BUILD_ID : undefined,
  cacheComponents: true,
  partialPrefetching: true,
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
