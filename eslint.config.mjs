import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Carbon Modal 은 닫힐 때 초점을 연 곳으로 돌려주지 않는다. 앱의 모달(@/components/app-modal)을 쓴다.
const carbonModal = {
  name: "@carbon/react",
  importNames: ["Modal"],
  message: "@/components/app-modal 의 Modal 을 쓰세요. 닫힐 때 초점을 연 곳으로 돌려줍니다.",
};

// 화면 쪽 코드가 서버 모듈을 값으로 가져오면 DB·비밀값을 다루는 코드가 브라우저 묶음에 딸려 들어갈 수 있다.
// 형(type)만 가져오는 것은 컴파일할 때 지워지므로 허용한다. 응답 모양은 src/lib 에 적어 두고 쓴다.
const serverModules = {
  group: ["@/server", "@/server/**", ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((depth) => [`${"../".repeat(depth)}server`, `${"../".repeat(depth)}server/**`])],
  allowTypeImports: true,
  message: "화면 쪽 코드는 src/server 를 값으로 가져올 수 없습니다. 형만 필요하면 import type 을 쓰고, 응답 모양은 src/lib 에 둡니다.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/app-modal.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { paths: [carbonModal] }],
    },
  },
  {
    // 화면 쪽 코드: 공용 컴포넌트, 브라우저에서도 도는 src/lib, 그리고 src/app 아래에서 서버 입구가 아닌 파일.
    // 서버 입구(page·layout·route, API)는 세션 확인과 조회를 위해 src/server 를 가져온다.
    files: ["src/components/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}"],
    ignores: ["src/components/app-modal.tsx", "src/app/api/**", "src/app/**/page.tsx", "src/app/**/layout.tsx", "src/app/**/route.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { paths: [carbonModal], patterns: [serverModules] }],
    },
  },
  {
    // 로그인·초대·비밀번호 화면은 page 파일 자체가 브라우저에서 돈다("use client"). 위 예외에서 빠지지 않게 따로 건다.
    files: ["src/app/(auth)/**/page.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { paths: [carbonModal], patterns: [serverModules] }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 워커·마이그레이션 묶음 결과물(scripts/build-server.mjs)
    "dist/**",
    "packages/*/dist/**",
    // 설치한 패키지에서 복사한 정적 자산
    "public/vendor/**",
  ]),
]);

export default eslintConfig;
