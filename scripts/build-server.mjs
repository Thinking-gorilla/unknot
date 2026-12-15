// 워커·마이그레이션·시드·운영 명령을 각각 하나의 파일로 묶는다. 운영 이미지에서 tsx 없이 node로 실행한다.
import { build } from "esbuild";

await build({
  entryPoints: {
    worker: "src/worker/index.ts",
    migrate: "src/server/db/migrate.ts",
    seed: "src/server/db/seed.ts",
    admin: "src/server/ops/admin-cli.ts",
    "dev-bucket": "scripts/dev-bucket.mjs",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  // pg-native: pg가 선택적으로 찾는 네이티브 드라이버. 쓰지 않는다.
  // @node-rs/argon2: 네이티브 바이너리라 묶지 않고 이미지의 node_modules 에서 읽는다.
  external: ["pg-native", "@node-rs/argon2"],
  // 묶은 ESM 안에서 CommonJS 의존성이 require를 쓸 수 있게 한다.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "info",
});
