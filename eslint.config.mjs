import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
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
