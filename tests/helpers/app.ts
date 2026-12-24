import { createHash } from "node:crypto";
import { createApp, type App } from "@/server/app";
import { readEnv } from "@/server/env";
import { urlShape, type Outbound, type PostResult } from "@/server/integrations/outbound";
import type { Storage } from "@/server/integrations/storage";
import { APP_URL, openTestDb, TEST_SECRET, TEST_URL } from "./db";

type Handler = (req: Request, segment?: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** 실제 저장소처럼 내용이 같으면 같은 etag 를 준다(복사본의 etag 는 원본과 같다). */
const etagOf = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

/** 메모리 저장소. 서명 주소 대신 put() 으로 파일을 넣는다. */
export function memoryStorage() {
  const files = new Map<string, Uint8Array>();
  const storage: Storage = {
    presignPut: async (key, contentType, sizeBytes) => ({
      url: `https://storage.test/${key}?signed=put`,
      headers: { "Content-Type": contentType, "Content-Length": String(sizeBytes) },
    }),
    head: async (key) => (files.has(key) ? { size: files.get(key)!.length, etag: etagOf(files.get(key)!) } : null),
    readStart: async (key, bytes) => files.get(key)!.subarray(0, bytes),
    copy: async (from, to) => {
      files.set(to, files.get(from)!);
      return { etag: etagOf(files.get(to)!) };
    },
    remove: async (key) => void files.delete(key),
    presignGet: async (key, fileName) => `https://storage.test/${key}?download=${encodeURIComponent(fileName)}`,
  };
  return { storage, files };
}

export type SentRequest = { url: string; body: string; headers: Record<string, string> };

/** 요청을 기록만 하는 외부 수신처. 호스트가 internal.test 면 내부망으로 풀린 것처럼 거절한다. */
export function recordingOutbound() {
  const sent: SentRequest[] = [];
  const state: { reply: PostResult } = { reply: { ok: true, status: 200 } };
  const outbound: Outbound = {
    check: async (url) => {
      const shape = urlShape(url);
      if (shape !== "ok") return shape;
      return new URL(url).hostname === "internal.test" ? "not_allowed" : "ok";
    },
    post: async (url, body, headers) => {
      sent.push({ url, body, headers });
      return state.reply;
    },
  };
  return { outbound, sent, state };
}

/** 시험 앱. DB와 인증·큐는 진짜를 쓰고, 저장소·봇 방지·시계만 바꾼다. 라우트가 쓰는 전역 앱 자리에 넣는다. */
export function createTestApp() {
  const { db, pool, close } = openTestDb();
  const memory = memoryStorage();
  const clock = { offset: 0 };
  const channel = recordingOutbound();
  const app: App = createApp({
    db,
    pool,
    // 발신지는 앞단(Cloudflare)이 알려 준 주소만 믿는다. 시험의 호출자는 그 머리글로 발신지를 정한다(client 의 ip).
    env: readEnv({ ...process.env, DATABASE_URL: TEST_URL, AUTH_SECRET: TEST_SECRET, APP_URL, TRUSTED_PROXY: "cloudflare" } as NodeJS.ProcessEnv),
    storage: memory.storage,
    botCheck: { siteKey: "test-site-key", verify: async (token) => token === "human" },
    outbound: channel.outbound,
    now: () => new Date(Date.now() + clock.offset),
  });
  (globalThis as unknown as { __unknotApp?: App }).__unknotApp = app;
  return {
    app,
    db,
    files: memory.files,
    /** 외부 알림 채널로 나간 요청과 다음 응답. */
    channel,
    /** 시계를 앞으로 돌린다. */
    advance: (ms: number) => void (clock.offset += ms),
    close: async () => {
      await app.queue.stop();
      await close();
    },
  };
}

export type Reply<T = Record<string, unknown>> = { status: number; body: T; headers: Headers };

/** 쿠키를 들고 다니는 호출자. 브라우저 한 개나 토큰 하나에 해당한다. */
export function client(options: { token?: string; ip?: string } = {}) {
  const jar = new Map<string, string>();
  async function call<T = Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
    handler: Handler,
    method: string,
    path: string,
    init: { body?: unknown; params?: Record<string, string>; headers?: Record<string, string>; origin?: string | null } = {},
  ): Promise<Reply<T>> {
    const headers = new Headers({ "cf-connecting-ip": options.ip ?? "203.0.113.10", ...init.headers });
    if (init.origin !== null && method !== "GET") headers.set("origin", init.origin ?? APP_URL);
    if (init.origin && method === "GET") headers.set("origin", init.origin);
    if (options.token) headers.set("authorization", `Bearer ${options.token}`);
    else if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const response = await handler(
      new Request(`${APP_URL}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }),
      { params: Promise.resolve(init.params ?? {}) },
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (value === "" || /max-age=0/i.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    const textBody = await response.text();
    return { status: response.status, body: (textBody ? JSON.parse(textBody) : {}) as T, headers: response.headers };
  }
  return { call, jar };
}
