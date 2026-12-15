import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOutbound, isPublicAddress, urlShape } from "@/server/integrations/outbound";

/** 외부 알림 채널의 주소 검사와 실제 요청(코드·상태 정의서 20.3). */
describe("주소 검사", () => {
  it("내부망·루프백·링크 로컬 주소는 공개 주소가 아니다", () => {
    for (const address of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.0.10", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPublicAddress(address), address).toBe(true);
  });

  it("https 이고 호스트 이름이 있어야 한다", () => {
    expect(urlShape("https://hooks.slack.com/services/x")).toBe("ok");
    expect(urlShape("http://hooks.slack.com/x")).toBe("not_allowed");
    expect(urlShape("https://10.0.0.1/x")).toBe("not_allowed");
    expect(urlShape("https://[::1]/x")).toBe("not_allowed");
    expect(urlShape("https://user:pw@hooks.slack.com/x")).toBe("not_allowed");
    expect(urlShape("https://localhost/x")).toBe("not_allowed");
    expect(urlShape("ftp://example.com/x")).toBe("invalid");
    expect(urlShape("not a url")).toBe("invalid");
  });

  it("이름이 내부 주소로 풀리면 거절한다", async () => {
    const outbound = createOutbound();
    expect(await outbound.check("https://localhost.localdomain.invalid/x")).toBe("not_allowed");
    expect(await outbound.check("http://example.com/x")).toBe("not_allowed");
  });
});

describe("실제 요청", () => {
  let server: Server;
  let base = "";
  const seen: { body: string; headers: Record<string, unknown> }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ body, headers: req.headers });
        const status = Number(new URL(req.url!, "http://x").searchParams.get("status") ?? 200);
        if (req.url?.startsWith("/slow")) return setTimeout(() => res.end("late"), 500);
        if (req.url?.startsWith("/redirect")) return res.writeHead(302, { location: "http://127.0.0.1/" }).end();
        res.writeHead(status).end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("운영 설정에서는 루프백 주소로 연결하지 않는다", async () => {
    const result = await createOutbound({ allowHttp: true }).post(`${base}/`, "{}", { "Content-Type": "application/json" });
    expect(result).toMatchObject({ ok: false, retryable: false });
    expect(seen).toHaveLength(0);
  });

  it("2xx 는 성공, 5xx·429 는 다시 시도, 그 밖의 4xx 와 리디렉션은 바로 실패", async () => {
    const outbound = createOutbound({ allowHttp: true, allowPrivate: true, timeoutMs: 200 });
    expect(await outbound.post(`${base}/?status=204`, '{"text":"hi"}', { "Content-Type": "application/json" })).toEqual({ ok: true, status: 204 });
    expect(seen.at(-1)).toMatchObject({ body: '{"text":"hi"}', headers: { "content-type": "application/json", "user-agent": "unknot-notifier" } });
    expect(await outbound.post(`${base}/?status=503`, "{}", {})).toMatchObject({ ok: false, retryable: true });
    expect(await outbound.post(`${base}/?status=429`, "{}", {})).toMatchObject({ ok: false, retryable: true });
    expect(await outbound.post(`${base}/?status=404`, "{}", {})).toMatchObject({ ok: false, retryable: false });
    expect(await outbound.post(`${base}/redirect`, "{}", {})).toMatchObject({ ok: false, retryable: false });
    expect(await outbound.post(`${base}/slow`, "{}", {})).toMatchObject({ ok: false, retryable: true, error: "응답이 없어 시간을 넘겼습니다." });
  });
});
