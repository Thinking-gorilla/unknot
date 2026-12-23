import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { getApp, type App } from "../app";
import { authenticateToken, bearerToken, denyToken, REAUTH_WINDOW_MS, requireScope, resolveSession, type Actor } from "../auth/actor";
import type { RateScope, Role, TokenScope } from "../db/schema";
import { sourceOf } from "../security/keys";
import { enforceLimit } from "../services/rate-limit";
import { ApiError, errorBody, fail } from "./errors";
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

export async function readJson(req: Request) {
  const raw = await req.text();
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
  if (access.reauth) {
    const at = actor.session?.reauthAt?.getTime() ?? 0;
    if (app.now().getTime() - at > REAUTH_WINDOW_MS) throw fail("REAUTH_REQUIRED");
  }
  return actor;
}

/** 다시 인증이 필요한 동작을 본문에 따라 가려야 할 때 핸들러 안에서 부른다. */
export function requireReauth(app: App, actor: Actor) {
  const at = actor.session?.reauthAt?.getTime() ?? 0;
  if (app.now().getTime() - at > REAUTH_WINDOW_MS) throw fail("REAUTH_REQUIRED");
}

/**
 * 라우트 핸들러를 만든다. 요청 식별값, Origin 검사, 인증·권한, 입력 검증, 오류 응답을 한곳에서 한다.
 * 업무 규칙은 서버 함수(services)에 있고 이 래퍼와 MCP 가 같은 함수를 부른다.
 */
export function route<A extends Access, S extends z.ZodType | undefined = undefined>(
  options: { access: A; body?: S; app?: () => App },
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
      const body = options.body ? parseInput(options.body, await readJson(req)) : undefined;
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
      console.error(`[api] ${requestId}`, error);
      return respond(json(errorBody(new ApiError("INTERNAL_ERROR"), requestId), 500));
    }
  }
  // 외부용 문서의 일치 확인이 읽는다: 어느 경로가 토큰을 허용하는지는 여기 선언이 기준이다.
  return Object.assign(handle, { access: options.access as Access });
}
