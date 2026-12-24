import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { isIP } from "node:net";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** 이메일·발신지처럼 종류가 적은 값으로 만드는 집계 키. 소금 없는 해시는 되돌릴 수 있어 HMAC을 쓴다. */
export const keyedHash = (secret: string, purpose: string, value: string) =>
  createHmac("sha256", secret).update(`${purpose}\n${value}`).digest("hex");

/** 160비트 이상의 무작위 값. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/**
 * 초대·재설정 토큰. 토큰은 저장하지 않고 nonce 에서 다시 계산한다(메일을 보낼 때 워커가 같은 값을 만든다).
 * DB에는 nonce 와 토큰의 해시만 둔다. nonce 만으로는 서버 비밀키 없이 토큰을 만들 수 없다.
 */
export const derivedToken = (secret: string, purpose: "invitation" | "password_reset", nonce: string) =>
  createHmac("sha256", secret).update(`token:${purpose}\n${nonce}`).digest("base64url");

const cursorKey = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "", "unknot:cursor", 32));

/** 목록 커서. 내부 순번이 들어가므로 암호화하고 변조를 막는다. */
export function sealCursor(secret: string, value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cursorKey(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openCursor<T>(secret: string, cursor: string): T | null {
  try {
    const raw = Buffer.from(cursor, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", cursorKey(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * DB에 두는 비밀 값(외부 알림 채널의 주소·서명 비밀값)을 암호화한다. 용도마다 다른 키를 뽑는다.
 * AUTH_SECRET 을 바꾸면 열 수 없다.
 */
export function sealSecret(secret: string, purpose: string, plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(hkdfSync("sha256", secret, "", purpose, 32)), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openSecret(secret: string, purpose: string, sealed: string): string | null {
  try {
    const raw = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(hkdfSync("sha256", secret, "", purpose, 32)), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** 발신지: IPv4는 주소 하나, IPv6는 앞 64비트를 한 발신지로 본다. */
export function normalizeSource(ip: string | null | undefined) {
  const value = (ip ?? "").trim().replace(/^::ffff:/i, "");
  if (isIP(value) === 4) return value;
  if (isIP(value) === 6) {
    const [head, tail = ""] = value.toLowerCase().split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const full = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    return `${full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":")}::/64`;
  }
  return "unknown";
}

/**
 * 요청의 발신 주소. 호출자가 꾸밀 수 있는 값은 쓰지 않는다.
 *
 * 라우트 핸들러는 연결(소켓) 주소를 알 수 없다. Next.js 는 X-Forwarded-For 가 비어 있을 때만 연결 주소로 채우고
 * 호출자가 보낸 값은 그대로 두므로(next/dist/server/base-server.js), 이 머리글은 어느 모드에서도 믿지 않는다.
 *
 * - cloudflare: Cloudflare 가 덮어쓰는 CF-Connecting-IP 만 쓴다. 없으면 "unknown" 이다(터널을 거치지 않은 요청).
 *   터널을 거쳤는지는 코드가 확인하지 못한다. web 포트를 터널 밖에서 열지 않는 배포 구성이 이 값을 지킨다(기술 스펙 7.1).
 * - none: 발신 주소를 알 수 없으므로 모든 요청이 "unknown" 한 발신지다. 발신지별 한도는 전체 한도로 동작하고,
 *   허용 주소를 건 토큰은 거절된다.
 */
export function sourceOf(headers: Headers, trustedProxy: "cloudflare" | "none") {
  if (trustedProxy !== "cloudflare") return "unknown";
  return normalizeSource(headers.get("cf-connecting-ip"));
}
