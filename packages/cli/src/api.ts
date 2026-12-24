import { CliError, EXIT, exitCodeOf } from "./errors.js";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type Api = ReturnType<typeof createApi>;

/** 모든 호출 기록. 시험이 이 목록을 계약 문서(/openapi.json)의 경로와 대조한다. */
export const CALLS = [
  ["GET", "/ticket-options"],
  ["GET", "/tickets"],
  ["GET", "/tickets/{ticketId}"],
  ["POST", "/tickets"],
  ["POST", "/uploads"],
  ["GET", "/attachments/{attachmentId}"],
  ["PATCH", "/tickets/{ticketId}"],
  ["POST", "/tickets/{ticketId}/messages"],
  ["POST", "/tickets/{ticketId}/drafts"],
  ["POST", "/tickets/{ticketId}/transitions"],
  ["POST", "/tickets/{ticketId}/time-entries"],
  ["GET", "/queue-summary"],
  ["GET", "/projects"],
  ["GET", "/projects/{projectId}/repositories"],
  ["GET", "/projects/{projectId}/tasks"],
  ["POST", "/projects/{projectId}/tasks"],
  ["GET", "/tasks/{taskId}"],
  ["PATCH", "/tasks/{taskId}"],
] as const;

type Method = (typeof CALLS)[number][0];
type Path = (typeof CALLS)[number][1];

/** 외부 API 호출자. 토큰은 Authorization 머리글에만 넣고 어떤 출력·오류 문구에도 넣지 않는다. */
export function createApi(options: { server: string; token: string; fetch?: Fetch }) {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const base = options.server.replace(/\/+$/, "");
  async function call<T = Record<string, unknown>>(
    method: Method,
    path: Path,
    init: { params?: Record<string, string>; query?: Record<string, string | undefined>; body?: unknown; headers?: Record<string, string>; redirect?: RequestRedirect } = {},
  ): Promise<{ status: number; body: T; headers: Headers }> {
    const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(init.params?.[name] ?? ""));
    const query = new URLSearchParams(Object.entries(init.query ?? {}).filter((e): e is [string, string] => !!e[1]));
    const url = `${base}/api/v1${filled}${query.size ? `?${query}` : ""}`;
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        // 토큰을 실은 요청은 다른 주소로 따라가지 않는다. 넘겨받는 주소가 필요한 호출만 manual로 받는다.
        redirect: init.redirect ?? "error",
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          ...init.headers,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (error) {
      const cause = (error as { cause?: { message?: string } }).cause?.message ?? "";
      if (/redirect/i.test(cause)) throw new CliError("서버가 다른 주소로 넘겼습니다. 서버 주소(https, 끝의 경로)를 확인하세요.", EXIT.server);
      throw new CliError(`서버에 연결할 수 없습니다: ${(error as Error).message}`, EXIT.server);
    }
    const text = response.status === 302 ? "" : await response.text();
    let body: unknown = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new CliError(`서버 응답을 읽을 수 없습니다(HTTP ${response.status}).`, EXIT.server);
      }
    }
    if (response.status >= 400) {
      const error = (body as { error?: { code?: string; message?: string; fields?: { field: string; code: string }[]; retryAt?: string | null } }).error;
      const fields = error?.fields?.length ? ` (${error.fields.map((f) => `${f.field}: ${f.code}`).join(", ")})` : "";
      const retry = error?.retryAt ? ` ${error.retryAt} 이후에 다시 시도하세요.` : "";
      const login = response.status === 401 ? " `unknot login`으로 다시 로그인하세요." : "";
      throw new CliError(`${error?.code ?? `HTTP ${response.status}`}: ${error?.message ?? "요청이 실패했습니다."}${fields}${retry}${login}`, exitCodeOf(response.status), body);
    }
    return { status: response.status, body: body as T, headers: response.headers };
  }
  return { call, server: base, fetch: doFetch };
}

/** TKT-104, 104, UUID 를 티켓 식별값으로 바꾼다. 번호는 목록 검색으로 찾는다. */
export async function resolveTicket(api: Api, ref: string) {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) return ref;
  const number = ref.match(/^(?:TKT-)?(\d{1,9})$/i)?.[1];
  if (!number) throw new CliError(`티켓을 알 수 없습니다: ${ref}`, EXIT.request);
  for (const scope of ["all", "company", "mine"]) {
    const found = await api
      .call<{ items: { id: string; number: string }[] }>("GET", "/tickets", { query: { scope, query: `TKT-${number}`, limit: "5" } })
      .catch((error: CliError) => (error.exitCode === EXIT.request ? null : Promise.reject(error)));
    const hit = found?.body.items.find((item) => item.number === `TKT-${number}`);
    if (hit) return hit.id;
  }
  throw new CliError(`티켓을 찾을 수 없습니다: TKT-${number}`, EXIT.request);
}
