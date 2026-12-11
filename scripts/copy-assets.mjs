// Swagger UI 의 스크립트와 스타일을 앱에 포함한다. 외부 주소(CDN)에서 불러오지 않기 위해서다.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const from = path.dirname(createRequire(import.meta.url).resolve("swagger-ui-dist/package.json"));
const to = path.resolve("public/vendor/swagger");
mkdirSync(to, { recursive: true });
for (const file of ["swagger-ui-bundle.js", "swagger-ui.css"]) copyFileSync(path.join(from, file), path.join(to, file));
