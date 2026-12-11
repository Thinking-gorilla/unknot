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
