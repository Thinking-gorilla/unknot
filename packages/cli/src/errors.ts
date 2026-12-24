/** 종료 코드(API 명세 10.4): 0 성공, 1 요청 오류, 2 인증 실패, 3 요청 한도, 4 네트워크·서버 오류. */
export const EXIT = { ok: 0, request: 1, auth: 2, rate: 3, server: 4 } as const;

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

export function exitCodeOf(status: number) {
  if (status === 401) return EXIT.auth;
  if (status === 429) return EXIT.rate;
  if (status >= 500) return EXIT.server;
  return EXIT.request;
}

/**
 * 서버 MCP 호출 실패. status는 HTTP 상태, code는 서버 오류 코드(API 명세 2절), retryAt은 요청 한도가 풀리는 시각(ms)이다.
 * 셋 다 없으면 연결 자체가 실패한 것이다.
 */
export class RemoteError extends Error {
  constructor(message: string, readonly detail: { status?: number; code?: string; retryAt?: number } = {}) {
    super(message);
  }
  /** 잠시 뒤 다시 보내면 될 수 있는 실패인지. 권한·형식 오류는 다시 보내도 같다. */
  get temporary() {
    const { status, code } = this.detail;
    if (code) return code === "RATE_LIMITED" || code === "INTERNAL_ERROR";
    return status === undefined || status === 408 || status === 429 || status >= 500;
  }
}
