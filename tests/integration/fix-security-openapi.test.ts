import { afterAll, expect, it } from "vitest";
import { GET as openapi } from "@/app/api/v1/openapi.json/route";
import { createTestApp } from "../helpers/app";

/** 보안 점검(2026-12-24) 12번: 로그인 없이 읽는 계약 문서에 배포한 코드 버전을 싣지 않는다. */
const t = createTestApp();
afterAll(t.close);

it("계약 문서의 버전은 계약 번호이고 BUILD_ID 가 아니다", async () => {
  (t.app.env as { BUILD_ID: string }).BUILD_ID = "build-7f3a9c1";
  const response = openapi();
  expect(response.status).toBe(200);
  const text = await response.text();
  expect((JSON.parse(text) as { info: { version: string } }).info.version).toBe("1");
  expect(text).not.toContain("build-7f3a9c1");
});
