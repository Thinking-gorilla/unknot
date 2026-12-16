import { randomUUID } from "node:crypto";

export function localOrigin(input = `http://localhost:${process.env.UNKNOT_TEST_PORT || "18080"}`) {
  const url = new URL(input);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("로컬 HTTP 주소를 입력하세요. 예시 http://localhost:18080");
  }
  return url.origin;
}

export function localRequest(origin, path, { cookie, body, method = body ? "POST" : "GET", json = true, signal } = {}) {
  const headers = new Headers({ accept: json ? "application/json" : "text/html" });
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) {
    headers.set("content-type", "application/json");
    headers.set("origin", origin);
    headers.set("idempotency-key", randomUUID());
  }
  return fetch(origin + path, { method, headers, body: JSON.stringify(body), redirect: "manual", signal: signal ?? AbortSignal.timeout(10_000) });
}
