import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * 외부 알림 채널로 보내는 요청(코드·상태 정의서 20.3).
 * 관리자가 넣은 주소로 서버가 요청을 보내므로, 내부망·루프백 주소는 등록할 때와 보낼 때 모두 막는다.
 */
export type PostResult = { ok: true; status: number } | { ok: false; retryable: boolean; error: string };

export type Outbound = {
  /** 보낼 수 있는 주소인지. https 이고, 호스트가 IP 가 아니고, 공개 주소로 풀려야 한다. */
  check(url: string): Promise<"ok" | "invalid" | "not_allowed">;
  post(url: string, body: string, headers: Record<string, string>): Promise<PostResult>;
};

export const OUTBOUND_TIMEOUT_MS = 10_000;
const MAX_URL = 2000;

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 127],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** 공개 인터넷 주소인지. IPv4 가 들어 있는 IPv6(::ffff:a.b.c.d)는 IPv4 로 본다. */
export function isPublicAddress(address: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const value = mapped ? mapped[1] : address;
  const family = isIP(value);
  if (!family) return false;
  return !blocked.check(value, family === 4 ? "ipv4" : "ipv6");
}

/** 주소의 모양만 본다(이름 풀이 없이). */
export function urlShape(value: string, policy: { allowHttp?: boolean; allowIp?: boolean } = {}): "ok" | "invalid" | "not_allowed" {
  if (value.length > MAX_URL) return "invalid";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "https:" && !(policy.allowHttp && url.protocol === "http:")) return url.protocol === "http:" ? "not_allowed" : "invalid";
  if (url.username || url.password) return "not_allowed";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return "invalid";
  if (isIP(host) && !policy.allowIp) return "not_allowed";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return policy.allowIp ? "ok" : "not_allowed";
  return "ok";
}

const resolveAll = (host: string) =>
  new Promise<LookupAddress[]>((resolve, reject) => dnsLookup(host, { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses))));

/**
 * allowPrivate·allowHttp 는 시험에서 로컬 서버로 실제 요청 경로를 돌려 보기 위한 값이다. 운영에서는 쓰지 않는다.
 */
export function createOutbound(policy: { allowPrivate?: boolean; allowHttp?: boolean; timeoutMs?: number } = {}): Outbound {
  const shape = (url: string) => urlShape(url, { allowHttp: policy.allowHttp, allowIp: policy.allowPrivate });
  const allowed = (address: string) => policy.allowPrivate || isPublicAddress(address);
  return {
    async check(url) {
      const result = shape(url);
      if (result !== "ok") return result;
      try {
        const addresses = await resolveAll(new URL(url).hostname.replace(/^\[|\]$/g, ""));
        return addresses.length && addresses.every((a) => allowed(a.address)) ? "ok" : "not_allowed";
      } catch {
        return "not_allowed";
      }
    },
    post(url, body, headers) {
      if (shape(url) !== "ok") return Promise.resolve({ ok: false, retryable: false, error: "허용되지 않는 주소입니다." });
      const target = new URL(url);
      const send = target.protocol === "https:" ? httpsRequest : httpRequest;
      return new Promise<PostResult>((resolve) => {
        let settled = false;
        const done = (result: PostResult) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        const req = send(
          target,
          {
            method: "POST",
            headers: { ...headers, "Content-Length": String(Buffer.byteLength(body)), "User-Agent": "unknot-notifier" },
            timeout: policy.timeoutMs ?? OUTBOUND_TIMEOUT_MS,
            // 이름을 푼 바로 그 주소로 연결한다. 검사와 연결 사이에 주소가 바뀌는 것을 막는다.
            lookup(hostname, options, callback) {
              dnsLookup(hostname, { ...(typeof options === "object" ? options : {}), all: true }, (error, found) => {
                const addresses = (found ?? []) as LookupAddress[];
                if (error) return callback(error, "", 0);
                if (!addresses.length || !addresses.every((a) => allowed(a.address))) {
                  return callback(Object.assign(new Error("내부망 주소로는 보낼 수 없습니다."), { code: "EBLOCKED" }), "", 0);
                }
                if (typeof options === "object" && options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
                callback(null, addresses[0].address, addresses[0].family);
              });
            },
          },
          (res) => {
            const status = res.statusCode ?? 0;
            res.resume();
            res.on("end", () => {
              if (status >= 200 && status < 300) return done({ ok: true, status });
              done({ ok: false, retryable: status === 408 || status === 429 || status >= 500, error: `받는 쪽이 ${status}로 응답했습니다.` });
            });
            res.on("error", () => done({ ok: false, retryable: true, error: "응답을 읽지 못했습니다." }));
          },
        );
        req.on("timeout", () => {
          req.destroy();
          done({ ok: false, retryable: true, error: "응답이 없어 시간을 넘겼습니다." });
        });
        req.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "EBLOCKED") return done({ ok: false, retryable: false, error: error.message });
          done({ ok: false, retryable: true, error: `연결하지 못했습니다(${error.code ?? "오류"}).` });
        });
        req.end(body);
      });
    },
  };
}
