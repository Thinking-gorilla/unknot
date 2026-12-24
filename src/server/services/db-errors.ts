type PgError = { code?: string; constraint?: string; cause?: PgError };

/** 유일 제약(23505) 위반인지. constraint 를 주면 그 제약의 위반일 때만 참이다. 드라이버 오류가 cause 에 담겨 오는 경우도 본다. */
export function isUniqueViolation(error: unknown, constraint?: string) {
  for (let e = error as PgError | undefined, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (e.code === "23505") return constraint === undefined || e.constraint === constraint;
  }
  return false;
}
