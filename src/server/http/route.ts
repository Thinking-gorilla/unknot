import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { getApp, type App } from "../app";
import { assertRecentReauth, authenticateToken, bearerToken, denyToken, requireScope, resolveSession, type Actor } from "../auth/actor";
import type { RateScope, Role, TokenScope } from "../db/schema";
import { refreshConnections } from "../integrations/connections";
import { sourceOf } from "../security/keys";
import { enforceLimit } from "../services/rate-limit";
import { ApiError, errorBody, fail, logError } from "./errors";
import { parseInput } from "./input";

type Access =
  /** 비로그인 공개 경로. Origin 검사를 하지 않는다. */
  | { kind: "public"; rate?: RateScope }
  /** 로그인 전의 인증 경로. Origin 검사와 발신지 한도를 적용한다. */
  | { kind: "anonymous"; rate?: RateScope }
  | {
      kind: "session";
      roles?: Role[];
      /** 최근 10분 안에 다시 인증한 세션만. */
      reauth?: boolean;
      /** 「토큰 허용」. 이 범위 가운데 하나를 가진 토큰으로도 부를 수 있다. */
      token?: TokenScope[];
    };

export type Context<B, A extends Access> = {
  app: App;
  req: Request;
  requestId: string;
  source: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: B;
  actor: A extends { kind: "session" } ? Actor : null;
};

type Result = Response | { status?: number; body?: unknown; headers?: Headers };

export const json = (body: unknown, status = 200, headers?: Headers): Result => ({ status, body, headers });
export const noContent = (headers?: Headers): Result => ({ status: 204, headers });

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** JSON 요청 본문의 한도. 가장 긴 입력(본문 20000자)과 목록 입력을 넉넉히 담는다. */
export const JSON_BODY_LIMIT = 1024 * 1024;

/**
 * 요청 본문을 한도까지만 읽는다. Content-Length 가 한도를 넘으면 읽지 않고 거절하고,
 * 길이를 알리지 않았거나 속였으면 읽으면서 세다가 넘는 순간 끊는다.
 * 서명 확인과 JSON 해석보다 먼저 부른다. 인증 없는 경로가 큰 본문으로 메모리를 채우지 못하게 한다.
 */
export async function readBody(req: Request, limit: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) throw fail("PAYLOAD_TOO_LARGE");
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw fail("PAYLOAD_TOO_LARGE");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * 서명으로 인증하는 웹훅의 본문. 서명 머리글이 없는 요청은 어차피 거절되므로 본문을 읽지 않는다.
 */
export function readSignedBody(req: Request, signatureHeader: string, limit: number): Promise<Uint8Array> {
  return req.headers.get(signatureHeader) ? readBody(req, limit) : Promise.resolve(new Uint8Array());
}

export async function readJson(req: Request, limit = JSON_BODY_LIMIT) {
  const raw = new TextDecoder().decode(await readBody(req, limit));
  if (raw.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("object");
    return value;
  } catch {
    throw fail("INVALID_REQUEST");
  }
}

async function authenticate(app: App, req: Request, access: Extract<Access, { kind: "session" }>, source: string) {
  const token = bearerToken(req.headers);
  let actor: Actor | null;
  if (token) {
    actor = await authenticateToken(app, token, "api", source);
    if (!access.token) await denyToken(app, actor, new URL(req.url).pathname);
    await requireScope(app, actor, access.token!);
  } else {
    if (MUTATING.has(req.method) && req.headers.get("origin") !== new URL(app.env.APP_URL).origin) throw fail("INVALID_REQUEST");
    actor = await resolveSession(app, req.headers);
    if (!actor) throw fail("AUTH_REQUIRED");
  }
  if (access.roles && !access.roles.includes(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  if (access.reauth) assertRecentReauth(app, actor);
  return actor;
}

/** 다시 인증이 필요한 동작을 본문에 따라 가려야 할 때 핸들러 안에서 부른다. */
export function requireReauth(app: App, actor: Actor) {
  assertRecentReauth(app, actor);
}

/**
 * 라우트 핸들러를 만든다. 요청 식별값, Origin 검사, 인증·권한, 입력 검증, 오류 응답을 한곳에서 한다.
 * 업무 규칙은 서버 함수(services)에 있고 이 래퍼와 MCP 가 같은 함수를 부른다.
 */
export function route<A extends Access, S extends z.ZodType | undefined = undefined>(
  options: { access: A; body?: S; app?: () => App; /** JSON 본문 한도(바이트). 기본 1MiB. */ bodyLimit?: number },
  handler: (ctx: Context<S extends z.ZodType ? z.infer<S> : undefined, A>) => Promise<Result>,
) {
  type Segment = { params: Promise<Record<string, string>> };
  // 직접 호출할 때는 경로 변수가 없을 수 있다. Next의 라우트 검사에는 두 인수 서명을 제공한다.
  function handle(req: Request, segment?: Segment): Promise<Response>;
  function handle(req: Request, segment: Segment): Promise<Response>;
  async function handle(req: Request, segment?: Segment) {
    const requestId = `req_${randomBytes(6).toString("hex")}`;
    const respond = (result: Result) => {
      if (result instanceof Response) {
        result.headers.set("X-Request-Id", requestId);
        return result;
      }
      const headers = result.headers ?? new Headers();
      headers.set("X-Request-Id", requestId);
      headers.set("Cache-Control", "no-store");
      return result.body === undefined
        ? new Response(null, { status: result.status ?? 204, headers })
        : Response.json(result.body, { status: result.status ?? 200, headers });
    };
    try {
      const app = (options.app ?? getApp)();
      const { access } = options;
      const source = sourceOf(req.headers, app.env.TRUSTED_PROXY);
      let actor: Actor | null = null;
      if (access.kind === "session") {
        actor = await authenticate(app, req, access, source);
      } else {
        if (access.kind === "anonymous" && MUTATING.has(req.method)) {
          if (req.headers.get("origin") !== new URL(app.env.APP_URL).origin) throw fail("INVALID_REQUEST");
        }
        const rate = access.rate ?? (access.kind === "anonymous" ? "auth_source" : undefined);
        if (rate) await enforceLimit(app.db, app.env.AUTH_SECRET, rate, source, app.now());
      }
      const body = options.body ? parseInput(options.body, await readJson(req, options.bodyLimit)) : undefined;
      await refreshConnections(app);
      return respond(
        await handler({
          app,
          req,
          requestId,
          source,
          params: (await segment?.params) ?? {},
          query: new URL(req.url).searchParams,
          body: body as never,
          actor: actor as never,
        }),
      );
    } catch (error) {
      if (error instanceof ApiError) return respond(json(errorBody(error, requestId), error.status));
      logError(`[api] ${requestId}`, error);
      return respond(json(errorBody(new ApiError("INTERNAL_ERROR"), requestId), 500));
    }
  }
  // 외부용 문서의 일치 확인이 읽는다: 어느 경로가 토큰을 허용하는지는 여기 선언이 기준이다.
  return Object.assign(handle, { access: options.access as Access });
}
