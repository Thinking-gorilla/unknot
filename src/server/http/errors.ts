export type FieldCode =
  | "REQUIRED"
  | "INVALID_FORMAT"
  | "TOO_SHORT"
  | "TOO_LONG"
  | "NOT_ALLOWED"
  | "DUPLICATE"
  | "WEAK_PASSWORD"
  | "IN_USE";
export type FieldError = { field: string; code: FieldCode };

const TABLE = {
  INVALID_REQUEST: [400, "요청 형식이 올바르지 않습니다."],
  AUTH_REQUIRED: [401, "로그인이 필요합니다."],
  INVALID_CREDENTIALS: [401, "이메일, 비밀번호 또는 인증 코드를 확인해 주세요."],
  WIDGET_ORIGIN_DENIED: [403, "허용되지 않은 사이트입니다."],
  ACTION_NOT_ALLOWED: [403, "이 동작을 할 권한이 없습니다."],
  SCOPE_REQUIRED: [403, "토큰의 허용 범위에 이 동작이 없습니다."],
  TOKEN_NOT_ALLOWED: [403, "토큰으로는 할 수 없는 동작입니다."],
  REAUTH_REQUIRED: [403, "비밀번호를 다시 확인해 주세요."],
  RESOURCE_NOT_FOUND: [404, "대상을 찾을 수 없습니다."],
  VERSION_CONFLICT: [409, "다른 사람이 먼저 바꿨습니다. 새로 읽고 다시 시도해 주세요."],
  INVALID_TRANSITION: [409, "지금 상태에서는 할 수 없는 동작입니다."],
  AGENT_BUSY: [409, "이 PC에서 다른 작업을 실행 중입니다."],
  AGENT_OFFLINE: [409, "로컬 에이전트를 시작하고 연결을 확인하세요."],
  TASK_NOT_READY: [409, "작업 상세에서 남은 완료 조건을 확인하세요."],
  TICKET_CLOSED: [409, "종료된 요청입니다. 새 요청을 접수해 주세요."],
  JIRA_NOT_CONFIGURED: [409, "이 프로젝트의 Jira 설정을 확인하세요."],
  JIRA_ACCOUNT_REQUIRED: [409, "내 계정에서 Jira 계정을 먼저 연결해 주세요."],
  JIRA_ACCOUNT_REJECTED: [409, "Jira가 저장된 내 토큰을 받지 않습니다. 내 계정에서 다시 연결해 주세요."],
  ISSUE_LOOKUP_FAILED: [502, "원본 이슈를 조회할 수 없습니다."],
  POST_UNCONFIRMED: [502, "외부 등록 여부를 확인한 뒤 reconcile_task_post로 처리하세요."],
  SERVICE_IN_USE: [409, "GitHub App 설치가 연결돼 있습니다. 아래 GitHub 설치에서 연결을 끊은 뒤 다시 시도해 주세요."],
  SERVICE_NOT_CONNECTED: [409, "연결하지 않은 서비스입니다. 먼저 연결해 주세요."],
  SERVICE_REJECTED: [422, "서비스가 인증 정보를 받지 않았습니다. 입력한 값과 권한을 확인해 주세요."],
  SERVICE_MODEL_UNKNOWN: [422, "이 API 키로 쓸 수 없는 모델입니다. 모델 이름을 확인해 주세요."],
  SERVICE_UNREACHABLE: [502, "서비스에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."],
  GITHUB_NOT_CONFIGURED: [409, "GitHub 연동이 설정되지 않았습니다."],
  RELEASE_BRANCHES_REQUIRED: [409, "저장소의 dev·stage·prod 브랜치를 먼저 설정해 주세요."],
  RELEASE_CANDIDATE_CHANGED: [409, "선택한 PR의 변경 내용 또는 상태가 바뀌었습니다. 후보를 다시 불러와 선택해 주세요."],
  RELEASE_DEPLOYMENT_EVIDENCE_REQUIRED: [422, "배포 기록과 계획 범위를 대조한 근거를 입력해 주세요."],
  REPOSITORY_NOT_USABLE: [409, "고른 저장소가 프로젝트에 연결돼 있지 않거나 쓸 수 없습니다. 프로젝트 저장소와 운영 설정을 확인해 주세요."],
  REPOSITORY_BUSY: [409, "이 저장소에 진행 중인 이관이나 작업 이슈가 있어 뺄 수 없습니다."],
  PREVIEW_STALE: [409, "미리보기 뒤 내용이 바뀌었습니다. 다시 확인해 주세요."],
  TRANSFER_PENDING: [409, "GitHub 이관이 끝나지 않아 해결할 수 없습니다."],
  VERIFICATION_REQUIRED: [409, "최신 QA 통과와 그 뒤 운영 반영 확인이 있어야 해결할 수 있습니다."],
  USE_PRIMARY_TICKET: [409, "중복으로 연결된 요청입니다. 대표 요청에서 이관해 주세요."],
  APPROVAL_REQUIRED: [409, "사전 승인을 받아야 처리할 수 있습니다."],
  CODE_ANALYSIS_FAILED: [422, "분석 근거를 확인할 수 없습니다. 파일 경로와 AI 설정을 확인하세요."],
  CODE_ANALYSIS_DISABLED: [409, "서버의 AI 코드 분석 설정을 확인하세요."],
  AI_TRIAGE_DISABLED: [409, "이 요청에는 AI 분류 추천을 쓸 수 없습니다."],
  IDEMPOTENCY_CONFLICT: [409, "같은 제출 키로 다른 내용을 보냈습니다."],
  FILE_TOO_LARGE: [413, "파일이 너무 큽니다."],
  PAYLOAD_TOO_LARGE: [413, "요청 본문이 너무 큽니다."],
  VALIDATION_FAILED: [422, "입력한 내용을 확인해 주세요."],
  TOKEN_INVALID: [422, "링크가 올바르지 않거나 만료됐습니다."],
  BOT_CHECK_FAILED: [422, "자동 입력 방지 확인에 실패했습니다. 다시 시도해 주세요."],
  UPLOAD_NOT_READY: [422, "첨부 파일을 확인할 수 없습니다. 다시 올려 주세요."],
  RATE_LIMITED: [429, "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."],
  LOGIN_LOCKED: [429, "로그인 시도가 많아 잠시 막혔습니다."],
  INTERNAL_ERROR: [500, "일시적인 오류입니다. 다시 시도해 주세요."],
  GITHUB_LOOKUP_FAILED: [502, "GitHub 브랜치 또는 PR을 조회하지 못했습니다. 저장소 접근 권한을 확인하고 다시 시도해 주세요."],
} as const;

export type ErrorCode = keyof typeof TABLE;

export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    readonly extra: {
      fields?: FieldError[];
      retryAt?: Date;
      scope?: string;
      missing?: string[];
      repositories?: string[];
      blocking?: { transfers: number; taskIssues: number };
    } = {},
  ) {
    super(TABLE[code][1]);
    this.status = TABLE[code][0];
  }
}

export const fail = (code: ErrorCode, extra?: ConstructorParameters<typeof ApiError>[1]) => new ApiError(code, extra);
export const invalid = (field: string, code: FieldCode) => new ApiError("VALIDATION_FAILED", { fields: [{ field, code }] });

export function errorBody(error: ApiError, requestId: string) {
  return {
    error: {
      code: error.code,
      message: error.message,
      fields: error.extra.fields ?? [],
      retryAt: error.extra.retryAt?.toISOString() ?? null,
      ...(error.extra.scope ? { scope: error.extra.scope } : {}),
      ...(error.extra.missing ? { missing: error.extra.missing } : {}),
      ...(error.extra.repositories ? { repositories: error.extra.repositories } : {}),
      ...(error.extra.blocking ? { blocking: error.extra.blocking } : {}),
    },
    requestId,
  };
}

type Diagnosable = Error & { query?: unknown; severity?: unknown; code?: unknown; constraint?: unknown; table?: unknown; column?: unknown; routine?: unknown };

/**
 * 로그에 남길 오류 요약. 오류 객체를 그대로 찍으면 실패한 질의의 매개변수(이메일, 본문, 토큰 해시 같은 입력값)가
 * 함께 남는다. 이름, DB 오류 코드, 자리표시자만 있는 질의문, 호출 위치만 남긴다.
 */
export function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: (typeof error === "string" ? error : typeof error).slice(0, 300) };
  const known = error as Diagnosable;
  // 질의 실패의 메시지는 "Failed query: … params: …" 라 매개변수가 들어 있다. 질의문은 query 로 따로 낸다.
  const failedQuery = typeof known.query === "string";
  // DB 서버의 오류 문구에도 입력값이 들어간다(형 변환 실패, 중복 키의 값). 코드와 제약 이름으로 충분하다.
  const fromDatabase = typeof known.severity === "string" && typeof known.code === "string";
  const out: Record<string, unknown> = { name: error.name };
  if (failedQuery) {
    out.message = "Failed query";
    out.query = (known.query as string).slice(0, 2000);
  } else if (!fromDatabase) {
    out.message = error.message.slice(0, 300);
  }
  for (const key of ["code", "constraint", "table", "column", "routine"] as const) {
    if (typeof known[key] === "string") out[key] = known[key];
  }
  // stack 의 첫 줄은 메시지와 같으므로 호출 위치 줄만 고른다.
  out.at = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 8).map((line) => line.trim());
  if (error.cause !== undefined && depth < 2) out.cause = describeError(error.cause, depth + 1);
  return out;
}

/** 처리하지 못한 오류를 한 줄로 남긴다. */
export function logError(label: string, error: unknown) {
  console.error(label, JSON.stringify(describeError(error)));
}
