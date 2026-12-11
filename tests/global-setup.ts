import "dotenv/config";
import { runMigrations } from "../src/server/db/migrate";

/** 시험은 항상 별도 시험 DB에서 돈다. 개발 DB 주소로는 시작하지 않는다. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL 이 필요합니다. .env.example 을 참고하세요.");
  if (!new URL(url).pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL 의 데이터베이스 이름은 _test 로 끝나야 합니다.");
  }
  process.env.DATABASE_URL = url;
  process.env.AUTH_SECRET ??= "test-secret-0123456789abcdef0123456789abcdef";
  await runMigrations(url);
}
