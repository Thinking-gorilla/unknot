"use client";

import { reloadTo } from "@/lib/navigate";

export type FieldError = { field: string; code: string };

/** API 오류. 화면은 code 로 분기하고 message 를 그대로 보여 준다. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: FieldError[] = [],
    readonly retryAt: string | null = null,
    readonly missing: string[] = [],
    /** VERIFICATION_REQUIRED: 운영 반영 확인이 빠진 저장소 이름표(API 명세 23.3). */
    readonly repositories: string[] = [],
    /** REPOSITORY_BUSY: 빼기를 막는 건수(API 명세 23.1). */
    readonly blocking: { transfers: number; taskIssues: number } | null = null,
  ) {
    super(message);
  }
  fieldCode(name: string) {
    return this.fields.find((field) => field.field === name)?.code;
  }
}

type Options = { body?: unknown; idempotencyKey?: string; redirectOnAuth?: boolean };

/** 같은 출처의 /api/v1 을 부른다. 세션이 끝났으면 로그인으로 보낸다. */
export async function api<T = unknown>(method: string, path: string, options: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiFailure(0, "NETWORK", "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
  }
  if (response.status === 204 || response.status === 202) return undefined as T;
  const data = await response.json().catch(() => null);
  if (response.ok) return data as T;
  const error = data?.error ?? {};
  const failure = new ApiFailure(response.status, error.code ?? "UNKNOWN", error.message ?? "요청을 처리하지 못했습니다.", error.fields ?? [], error.retryAt ?? null, error.missing ?? [], error.repositories ?? [], error.blocking ?? null);
  if (options.redirectOnAuth !== false && typeof window !== "undefined" && failure.code === "AUTH_REQUIRED") {
    reloadTo(`/login?next=${encodeURIComponent(window.location.pathname)}`);
  }
  throw failure;
}

export const newKey = () => crypto.randomUUID();

const FIELD_TEXT: Record<string, string> = {
  REQUIRED: "입력해 주세요.",
  TOO_SHORT: "너무 짧습니다.",
  TOO_LONG: "너무 깁니다.",
  INVALID_FORMAT: "형식이 올바르지 않습니다.",
  NOT_ALLOWED: "쓸 수 없는 값입니다.",
  DUPLICATE: "이미 쓰고 있는 값입니다.",
  WEAK_PASSWORD: "흔하거나 이름·이메일이 들어간 비밀번호는 쓸 수 없습니다.",
  IN_USE: "다른 설정에서 쓰고 있어 바꿀 수 없습니다.",
};
export const fieldText = (code?: string) => (code ? (FIELD_TEXT[code] ?? "값을 확인해 주세요.") : undefined);

/** 화면에 보여 줄 한 줄. 기다려야 하면 시각을 덧붙인다. */
export function failureText(error: unknown) {
  if (!(error instanceof ApiFailure)) return "요청을 처리하지 못했습니다.";
  if (error.retryAt) {
    const at = new Date(error.retryAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    return `${error.message} ${at} 이후에 다시 시도해 주세요.`;
  }
  return error.message;
}

export const TYPE_NAMES: Record<string, string> = { incident: "장애 신고", bug: "버그 신고", service_request: "서비스 요청", improvement: "개선 제안" };
// 고객 화면의 상태 이름(FSD §8). 담당자 화면도 M1에는 같은 이름을 쓴다.
export const STATUS_NAMES: Record<string, string> = { new: "접수됨", in_progress: "처리 중", waiting_for_requester: "답변 대기", resolved: "해결됨", closed: "종료" };
export const STATUS_TAGS: Record<string, "blue" | "purple" | "teal" | "green" | "gray"> = { new: "blue", in_progress: "purple", waiting_for_requester: "teal", resolved: "green", closed: "gray" };
export const CHANNEL_NAMES: Record<string, string> = { portal: "포털", public_form: "공개 양식", widget: "위젯", email: "메일", api: "API", monitoring: "모니터링" };
export const ROLE_NAMES: Record<string, string> = { admin: "관리자", agent: "담당자", member: "직원 요청자", customer_admin: "고객사 관리자", customer: "고객" };
/** API 토큰 상태의 이름과 태그 색. 모르는 값이 와도 화면이 깨지지 않게 tokenState() 로 읽는다. */
export const TOKEN_STATE: Record<string, [string, "green" | "gray" | "red"]> = { active: ["사용 중", "green"], expired: ["만료", "gray"], revoked: ["폐기", "red"] };
export const tokenState = (state: string): [string, "green" | "gray" | "red"] => TOKEN_STATE[state] ?? [state, "gray"];
export const dateTime = (value?: string | null) =>
  value ? new Date(value).toLocaleString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

// ── M2 코드 이름(코드·상태 정의서 9장) ─────────────────────────

/** 고객 화면의 상태 이름(코드·상태 정의서 9.4). 서버가 주는 customerStatus 로 고른다. */
export const CUSTOMER_STATUS_NAMES: Record<string, string> = { received: "접수됨", in_progress: "처리 중", waiting_for_you: "답변 대기", resolved: "해결됨", closed: "종료" };
export const CUSTOMER_STATUS_TAGS: Record<string, "blue" | "purple" | "teal" | "green" | "gray"> = { received: "blue", in_progress: "purple", waiting_for_you: "teal", resolved: "green", closed: "gray" };
export const PRIORITY_NAMES: Record<string, string> = { p1: "P1 긴급", p2: "P2 높음", p3: "P3 보통", p4: "P4 낮음" };
export const PRIORITY_TAGS: Record<string, "red" | "magenta" | "blue" | "gray"> = { p1: "red", p2: "magenta", p3: "blue", p4: "gray" };
export const URGENCY_NAMES: Record<string, string> = { low: "낮음", medium: "보통", high: "높음", critical: "긴급" };
export const IMPACT_NAMES: Record<string, string> = { low: "한 사람", medium: "한 팀·일부 기능", high: "고객사 전체·핵심 기능" };
// 우선순위 산정표(코드·상태 정의서 9.1). 저장 전에 보여 주는 미리보기용이고, 실제 값은 서버가 정한다.
const PRIORITY_MATRIX: Record<string, Record<string, string>> = {
  critical: { low: "p2", medium: "p1", high: "p1" },
  high: { low: "p3", medium: "p2", high: "p1" },
  medium: { low: "p4", medium: "p3", high: "p2" },
  low: { low: "p4", medium: "p4", high: "p3" },
};
export const priorityOf = (urgency: string, impact: string) => PRIORITY_MATRIX[urgency]?.[impact] ?? "p4";
export const AGE_NAMES: Record<string, string> = { lt1d: "1일 미만", "1to3d": "1 ~ 3일", "3to7d": "3 ~ 7일", "7to30d": "7 ~ 30일", gte30d: "30일 이상" };
export const STAGE_NAMES: Record<string, string> = { planning: "계획", development: "개발", qa: "QA", release: "운영 반영", notice: "고객 안내", done: "완료 가능" };
export const TASK_STATUS_NAMES: Record<string, string> = { todo: "할 일", in_progress: "진행 중", done: "완료" };
export const NOTIFICATION_NAMES: Record<string, string> = {
  ticket_created: "새 티켓 접수",
  ticket_assigned: "티켓 배정",
  mentioned: "메모에서 언급",
  requester_replied: "요청자 답변",
  reopen_requested: "재오픈 요청",
  draft_created: "답변 초안 승인 대기",
  task_assigned: "작업 배정",
  participant_added: "참여자로 추가됨",
  public_reply: "새 답변",
  resolved: "해결 안내",
  waiting_reminder: "답변 요청 다시 알림",
  closed_no_response: "무응답으로 종료",
  transfer_failed: "개발 이관 실패",
  mail_held: "수신 메일 보류",
  sla_warning: "SLA 기한 임박",
  sla_breached: "SLA 기한 초과",
  approval_requested: "사전 승인 요청",
  approval_decided: "사전 승인 결과",
  repository_assigned: "저장소 담당 지정",
  repository_deployment: "담당 저장소 운영 배포",
  project_qa_ready: "개발 작업 완료 · 검증 요청",
  deployment_confirmation_missing: "운영 반영 확인 누락",
};

/** 오늘 날짜(YYYY-MM-DD, 브라우저 시간대). */
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** 초를 "2일 3시간", "45분" 같은 길이로. */
export function duration(seconds?: number | null) {
  if (seconds === null || seconds === undefined) return "—";
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "1분 미만";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days) return hours ? `${days}일 ${hours}시간` : `${days}일`;
  if (hours) return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
  return `${rest}분`;
}
export const minutesText = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}` : `${minutes}분`);

/** 버전 충돌(다른 사람이 먼저 바꿈)인지. 화면은 최신 내용을 다시 읽고 알린다. */
export const isConflict = (error: unknown) => error instanceof ApiFailure && error.code === "VERSION_CONFLICT";
export const CONFLICT_TEXT = "다른 사람이 먼저 바꿔 최신 내용을 다시 불러왔습니다. 확인한 뒤 다시 시도해 주세요.";

// ── M3·M4 코드 이름(코드·상태 정의서 10장, 11장) ───────────────

/** 이관 상태(코드·상태 정의서 10.1). */
export const TRANSFER_STATUS_NAMES: Record<string, string> = {
  queued: "이관 대기",
  in_progress: "이관 중",
  linked: "연결됨",
  not_created: "실패",
  needs_review: "확인 필요",
  unlinked: "연결 해제",
};
export const TRANSFER_STATUS_TAGS: Record<string, "blue" | "purple" | "green" | "red" | "magenta" | "gray"> = {
  queued: "blue",
  in_progress: "purple",
  linked: "green",
  not_created: "red",
  needs_review: "magenta",
  unlinked: "gray",
};
/** 이관 오류 종류(코드·상태 정의서 10.2). */
export const TRANSFER_ERROR_NAMES: Record<string, string> = {
  config: "설정 문제(설치·저장소 허용)",
  permission: "권한 없음",
  rejected: "GitHub가 거절",
  temporary: "일시 오류",
  unknown: "결과 불명",
};
export const LINK_KIND_NAMES: Record<string, string> = { created: "새로 만듦", reconciled: "기존 이슈 대조", manual: "수동 연결" };
export const ISSUE_STATE_NAMES: Record<string, string> = { open: "열림", closed: "닫힘" };
export const ISSUE_REASON_NAMES: Record<string, string> = { completed: "완료", not_planned: "계획 없음", reopened: "다시 열림", duplicate: "중복" };
export const PR_STATE_NAMES: Record<string, string> = { open: "열림", closed: "닫힘", merged: "병합됨" };
export const PR_STATE_TAGS: Record<string, "green" | "gray" | "purple"> = { open: "green", closed: "gray", merged: "purple" };
export const RESOLUTION_PATH_NAMES: Record<string, string> = { normal: "일반", pending: "판정 보류", code_change: "코드 변경" };
export const QA_RESULT_NAMES: Record<string, string> = { passed: "통과", failed: "실패" };
export const DEPLOY_RESULT_NAMES: Record<string, string> = { success: "성공", failed: "실패" };
/** 해결에 빠진 조건(API 명세 15.4의 error.missing). */
export const MISSING_NAMES: Record<string, string> = { qa: "지금 변경 집합의 QA 통과", deploy: "QA 통과 뒤 운영 반영 확인(성공)" };

// ── M5 코드 이름 ────────────────────────────────────────────────

/** 메일 종류(mail_deliveries.kind). */
export const MAIL_KIND_NAMES: Record<string, string> = { invitation: "초대", password_reset: "비밀번호 재설정", admin_notice: "관리자 알림", ticket_notice: "티켓 알림", ticket_received: "접수 확인" };

// ── M6 이메일 접수(코드·상태 정의서 13장) ───────────────────────

export const INBOUND_STATUS_NAMES: Record<string, string> = { received: "처리 대기", ticket_created: "티켓 생성", reply_added: "답변 연결", held: "보류", ignored: "무시" };
export const INBOUND_STATUS_TAGS: Record<string, "gray" | "green" | "teal" | "red" | "cool-gray"> = { received: "gray", ticket_created: "green", reply_added: "teal", held: "red", ignored: "cool-gray" };
export const HOLD_REASON_NAMES: Record<string, string> = {
  auth_failed: "발신 도메인 인증 실패",
  token_invalid: "회신 토큰에 맞는 티켓 없음",
  token_expired: "종료 뒤 30일이 지난 티켓",
  ticket_closed: "종료된 티켓의 답장",
  sender_mismatch: "요청자·참여자가 아닌 발신자",
  sender_not_allowed: "새 접수를 받을 수 없는 발신자",
  no_reference: "회신 토큰 없는 답장",
  rate_limited: "짧은 시간에 너무 많은 접수",
};
export const AUTH_RESULT_NAMES: Record<string, string> = { pass: "통과", fail: "실패", none: "정보 없음" };
export const AUTO_KIND_NAMES: Record<string, string> = { auto_reply: "자동응답", bounce: "반송", bulk: "대량 발송" };

// ── M7 SLA(코드·상태 정의서 14장) ───────────────────────────────

export const SLA_STATE_NAMES: Record<string, string> = { met: "충족", paused: "일시정지", breached: "초과", warning: "임박", on_track: "정상" };
export const SLA_STATE_TAGS: Record<string, "green" | "gray" | "red" | "warm-gray" | "blue"> = { met: "green", paused: "gray", breached: "red", warning: "warm-gray", on_track: "blue" };
export const DEADLINE_KIND_NAMES: Record<string, string> = { response: "첫 응답", resolution: "해결" };

/** 업무분(null 이면 —). */
export const businessMinutesText = (minutes?: number | null) => (minutes === null || minutes === undefined ? "—" : minutesText(Math.max(0, minutes)));

/** 지정한 시간대로 날짜·시각을 보여 준다(조직·캘린더 시간대). */
export const dateTimeIn = (value: string | null | undefined, timeZone?: string | null) =>
  value ? new Date(value).toLocaleString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }) : "—";

// ── M8 GitHub Projects·CI·배포, 작업 이슈(코드·상태 정의서 15장) ─

/** 배포 기록 종류(deployment_records.kind). */
export const DEPLOYMENT_KIND_NAMES: Record<string, string> = { release: "릴리스", deployment: "배포", rollback: "롤백", approval: "승인" };
export const DEPLOYMENT_RESULT_NAMES: Record<string, string> = { published: "게시", success: "성공", failure: "실패", approved: "승인", rejected: "거절" };
export const DEPLOYMENT_RESULT_TAGS: Record<string, "blue" | "green" | "red" | "teal" | "magenta"> = { published: "blue", success: "green", failure: "red", approved: "teal", rejected: "magenta" };
/** GitHub Project 등록 상태(project_items.status). */
export const PROJECT_ITEM_STATUS_NAMES: Record<string, string> = { queued: "등록 대기", registered: "등록됨", failed: "등록 실패" };
export const PROJECT_ITEM_STATUS_TAGS: Record<string, "blue" | "green" | "red"> = { queued: "blue", registered: "green", failed: "red" };
/** CI 검사(check_runs.status·conclusion). */
export const CHECK_STATUS_NAMES: Record<string, string> = { queued: "대기", in_progress: "진행 중", completed: "완료" };
export const CHECK_CONCLUSION_NAMES: Record<string, string> = {
  success: "성공",
  failure: "실패",
  neutral: "중립",
  cancelled: "취소",
  skipped: "건너뜀",
  timed_out: "시간 초과",
  action_required: "조치 필요",
  stale: "오래됨",
};
export const CHECK_CONCLUSION_TAGS: Record<string, "green" | "red" | "gray" | "warm-gray"> = { success: "green", failure: "red", timed_out: "red", action_required: "warm-gray", cancelled: "gray", skipped: "gray", neutral: "gray", stale: "gray" };
/** 작업 이슈 연결 상태(task_issue_links.status). */
export const TASK_ISSUE_STATUS_NAMES: Record<string, string> = {
  queued: "생성 대기",
  in_progress: "생성 중",
  linked: "연결됨",
  needs_review: "확인 필요",
  not_created: "만들지 못함",
  disconnected: "연결 끊김",
};
export const TASK_ISSUE_STATUS_TAGS: Record<string, "blue" | "purple" | "green" | "magenta" | "red" | "gray"> = {
  queued: "blue",
  in_progress: "purple",
  linked: "green",
  needs_review: "magenta",
  not_created: "red",
  disconnected: "gray",
};
export const TASK_ISSUE_ORIGIN_NAMES: Record<string, string> = { created: "unknot에서 만듦", imported: "GitHub에서 가져옴" };
/** 이슈 가져오기 범위(projects.issue_import_mode). */
export const ISSUE_IMPORT_MODE_NAMES: Record<string, string> = { off: "가져오지 않음", label: "라벨", milestone: "마일스톤" };
/** 커밋 SHA 앞 7자. */
export const shortSha = (sha?: string | null) => (sha ? sha.slice(0, 7) : "—");

// ── M9 운영 장애·문제·지식 문서(코드·상태 정의서 16장) ─────────

/** 모니터링 소스의 최근 수신 결과(monitoring_sources.last_result). */
export const MONITORING_RESULT_NAMES: Record<string, string> = { accepted: "수락", duplicate: "중복", rejected: "거절", auth_failed: "인증 실패" };
export const MONITORING_RESULT_TAGS: Record<string, "green" | "gray" | "red" | "magenta"> = { accepted: "green", duplicate: "gray", rejected: "magenta", auth_failed: "red" };
/** 수신 이벤트의 처리 결과(monitoring_events.outcome). */
export const MONITORING_OUTCOME_NAMES: Record<string, string> = { ticket_created: "장애 접수", grouped: "기존 장애에 묶음", resolved: "해소 기록", ignored: "무시" };
export const MONITORING_OUTCOME_TAGS: Record<string, "red" | "purple" | "green" | "gray"> = { ticket_created: "red", grouped: "purple", resolved: "green", ignored: "gray" };
export const ALERT_STATUS_NAMES: Record<string, string> = { firing: "발생", resolved: "해소" };
export const SEVERITY_NAMES: Record<string, string> = { critical: "심각", major: "높음", minor: "보통", info: "정보" };
export const SEVERITY_TAGS: Record<string, "red" | "magenta" | "blue" | "gray"> = { critical: "red", major: "magenta", minor: "blue", info: "gray" };
/** 문제 상태(problems.status). */
export const PROBLEM_STATUS_NAMES: Record<string, string> = { pending: "조사 대기", investigating: "조사 중", known_error: "원인 확인", resolved: "해결" };
export const PROBLEM_STATUS_TAGS: Record<string, "gray" | "blue" | "purple" | "green"> = { pending: "gray", investigating: "blue", known_error: "purple", resolved: "green" };
/** 지식 문서(knowledge_articles). */
export const ARTICLE_STATUS_NAMES: Record<string, string> = { draft: "초안", in_review: "검토 중", published: "게시됨" };
export const ARTICLE_STATUS_TAGS: Record<string, "gray" | "blue" | "green"> = { draft: "gray", in_review: "blue", published: "green" };
export const AUDIENCE_NAMES: Record<string, string> = { public: "공개 FAQ", internal: "내부 문서" };
export const ARTICLE_ACTION_NAMES: Record<string, string> = { submit: "검토 요청", return: "초안으로 되돌리기", publish: "승인·게시", unpublish: "게시 내리기" };

// ── M10 고객 포털·양식 설정, 저장 보기·일괄 배정 (API 명세 21장, 코드·상태 정의서 17장) ──
/** 유형별 추가 항목(17.2). */
export const EXTRA_FIELD_NAMES: Record<string, string> = { environment: "환경", reproSteps: "재현 방법", expectedResult: "기대한 결과", doneCriteria: "완료 기준" };
/** 요청 유형의 공개 범위(17.1). */
export const VISIBILITY_NAMES: Record<string, string> = { public: "고객 포털·공개 양식", portal: "로그인한 고객 포털만", staff: "직원만" };
/** 포털 홈 진입점(17.1). */
export const ENTRY_NAMES: Record<string, { title: string; text: string }> = {
  incident: { title: "장애 신고", text: "서비스를 쓸 수 없거나 오류가 나서 바로 확인이 필요할 때" },
  improvement: { title: "개선 요청", text: "기능 개선이나 새 기능을 제안하고 싶을 때" },
  inquiry: { title: "일반 문의", text: "이용 방법이나 지원 절차가 궁금할 때" },
  faq: { title: "자주 묻는 질문", text: "로그인, 처리 상태처럼 자주 묻는 내용의 답을 찾을 때" },
  my_tickets: { title: "내 티켓", text: "접수한 요청의 진행 상황을 볼 때" },
};
/** 일괄 팀 배정의 건별 결과(17.5). */
export const BULK_RESULT_NAMES: Record<string, string> = { assigned: "배정함", unchanged: "이미 그 팀", failed: "실패" };
export const BULK_ERROR_NAMES: Record<string, string> = {
  VERSION_CONFLICT: "다른 사람이 먼저 바꿈",
  RESOURCE_NOT_FOUND: "볼 수 없거나 없는 티켓",
  TICKET_CLOSED: "종료된 티켓",
  ACTION_NOT_ALLOWED: "바꿀 권한 없음",
  VALIDATION_FAILED: "입력값 오류",
};

// ── M11 관계·처분·해결 확인·OLA·사전 승인 (API 명세 22장, 코드·상태 정의서 18장) ──
export const RELATION_KIND_NAMES: Record<string, string> = { related: "관련", duplicate: "같은 문제" };
/** 배포 없는 처분 사유(18.2). */
export const DISPOSITION_NAMES: Record<string, string> = {
  already_fixed: "이미 해결된 버전",
  config_change: "설정 변경",
  duplicate: "중복",
  cannot_reproduce: "재현 불가",
  approval_rejected: "승인 거절",
  withdrawn: "요청자 철회",
  invalid: "무효 접수",
};
export const DISPOSITION_CATEGORY_NAMES: Record<string, string> = { resolving: "해결형", closing: "종료형" };
/** 팀 OLA 구간(18.4). */
export const OLA_STATE_NAMES: Record<string, string> = { running: "진행 중", met: "목표 안에 넘김", breached: "목표 초과", no_target: "목표 없음" };
export const OLA_STATE_TAGS: Record<string, "blue" | "green" | "red" | "gray"> = { running: "blue", met: "green", breached: "red", no_target: "gray" };
export const SPAN_END_NAMES: Record<string, string> = { handoff: "다른 팀으로 넘김", unassigned: "팀 해제", resolved: "해결", closed: "종료" };
/** 사전 승인(18.5). */
export const APPROVAL_STATE_NAMES: Record<string, string> = { none: "승인 요청 없음", pending: "승인 대기", approved: "승인됨", rejected: "승인 거절" };
export const APPROVAL_STATE_TAGS: Record<string, "gray" | "purple" | "green" | "red"> = { none: "gray", pending: "purple", approved: "green", rejected: "red" };
