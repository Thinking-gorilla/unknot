import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    // 준비 단계도 DB를 쓴다. 기본값 10초는 느린 CI 서버에서 넘칠 수 있다.
    hookTimeout: 30_000,
  },
});
