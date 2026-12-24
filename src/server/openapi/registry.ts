import { z } from "zod";
import { TICKET_WORK_PHASES } from "@/lib/ticket-work";
import type { TokenScope } from "../db/schema";
import { uuid } from "../http/input";
import { workInput, reviewSnapshot, sourceInput } from "@/lib/task-work";
import { taskInput, taskPatch } from "../services/projects";
import { draftInput, messageInput, timeEntryInput, transitionInput, updateTicketInput } from "../services/ticket-ops";
import { CHANNELS, CONTENT_TYPES, MAX_FILE_BYTES, portalTicketInput, TICKET_STATUSES, TICKET_TYPES, uploadInput } from "../services/tickets";
import { IMPACTS, PRIORITIES, URGENCIES } from "../services/triage";

// 외부용 계약 문서의 등록부(API 명세 10.5). 「토큰 허용」 경로만 싣는다.
// 요청 스키마는 입력 검증에 쓰는 것과 같은 객체이고, 응답 스키마는 자동 시험이 실제 응답과 대조한다.

const time = z.iso.datetime();
const named = z.strictObject({ id: uuid, name: z.string() });
const day = z.string().describe("YYYY-MM-DD");
const customerStatus = z.enum(["received", "in_progress", "waiting_for_you", "resolved", "closed"]).describe("고객용 상태");
const staffOnly = "담당자·관리자 계정에만";
const workPhase = z.enum(TICKET_WORK_PHASES).nullable();
const file = z.strictObject({ id: uuid, fileName: z.string(), contentType: z.string(), sizeBytes: z.number().int() });
const author = z.strictObject({ name: z.string(), isMe: z.boolean() }).nullable().describe("고객 계정에는 직원 이름 대신 「지원팀」");

export const ticketSummary = z.strictObject({
  id: uuid,
  number: z.string().describe("사람이 읽는 번호. 예: TKT-104"),
  title: z.string(),
  type: z.enum(TICKET_TYPES),
  status: z.enum(TICKET_STATUSES),
  requester: z.strictObject({ name: z.string() }).nullable().optional().describe("scope 가 company, all 일 때"),
  channel: z.enum(CHANNELS).optional().describe("담당자·관리자 계정에만"),
  customer: named.nullable().optional().describe("담당자·관리자 계정에만"),
  customerStatus,
  version: z.number().int().optional().describe("담당자·관리자 계정에만. 일괄 배정의 expectedVersion(API 명세 21.4)"),
  priority: z.enum(PRIORITIES).optional().describe(staffOnly),
  urgency: z.enum(URGENCIES).optional().describe(staffOnly),
  impact: z.enum(IMPACTS).optional().describe(staffOnly),
  team: named.nullable().optional().describe(staffOnly),
  assignee: named.nullable().optional().describe(staffOnly),
  project: named.nullable().optional().describe(staffOnly),
  waitingSince: time.nullable().optional().describe(staffOnly),
  reopenRequested: z.boolean().optional().describe(staffOnly),
  pendingDrafts: z.number().int().optional().describe(staffOnly),
  intakeReviewedAt: time.nullable().optional().describe(staffOnly),
  createdAt: time,
  updatedAt: time,
});

const message = z.strictObject({
  id: uuid,
  visibility: z.enum(["public", "internal"]),
  purpose: z.enum(["reply", "note", "waiting", "resolution", "reopen", "reopen_request", "system"]),
  body: z.string(),
  author,
  attachments: z.array(file),
  via: z.enum(["web", "api", "mcp", "system", "email"]).optional().describe("담당자에게만. 이메일 회신은 email(API 명세 17.4)"),
  createdAt: time,
});

const transferSchema = z.strictObject({
  id: uuid,
  status: z.enum(["queued", "in_progress", "linked", "not_created", "needs_review", "unlinked"]),
  repository: z.strictObject({ id: uuid, fullName: z.string() }),
  title: z.string(),
  issue: z.strictObject({ number: z.number().int(), url: z.string().nullable(), state: z.enum(["open", "closed"]).nullable(), stateReason: z.string().nullable(), syncedAt: time.nullable() }).nullable(),
  pullRequests: z.array(z.strictObject({ number: z.number().int(), title: z.string(), url: z.string(), state: z.enum(["open", "closed", "merged"]), draft: z.boolean(), mergedAt: time.nullable() })),
  errorKind: z.enum(["config", "permission", "temporary", "rejected", "unknown"]).nullable(),
  errorMessage: z.string().nullable(),
  attempts: z.number().int(),
  reconciledAt: time.nullable(),
  reconcileCandidates: z.number().int().nullable(),
  linkKind: z.enum(["created", "reconciled", "manual"]).nullable(),
  decisionReason: z.string().nullable(),
  can: z.array(z.string()),
  createdBy: z.strictObject({ name: z.string() }),
  createdAt: time,
  updatedAt: time,
});

export const ticketDetail = z.strictObject({
  id: uuid,
  number: z.string(),
  title: z.string(),
  body: z.string(),
  type: z.enum(TICKET_TYPES),
  subtype: z.strictObject({ code: z.string(), name: z.string() }).nullable(),
  environment: z.string().nullable(),
  reproSteps: z.string().nullable(),
  expectedResult: z.string().nullable(),
  doneCriteria: z.string().nullable(),
  status: z.enum(TICKET_STATUSES),
  version: z.number().int(),
  customer: named.nullable(),
  requester: z.strictObject({ name: z.string(), isMe: z.boolean() }).nullable(),
  attachments: z.array(file).describe("접수 때 붙은 첨부. 답변의 첨부는 messages 에 있다"),
  customerStatus,
  messages: z.array(message).describe("고객 계정에는 공개 글만"),
  participants: z.array(z.strictObject({ id: uuid, name: z.string(), role: z.enum(["requester", "participant"]), email: z.string().optional(), removable: z.boolean() })),
  timeline: z.array(
    z.strictObject({ kind: z.string(), occurredAt: time, actor: author, detail: z.unknown().optional().describe("담당자에게는 전후 값, 고객에게는 상태 변경의 고객용 상태") }),
  ),
  closeReason: z.enum(["confirmed", "staff_closed", "no_response"]).nullable(),
  releaseUpdate: z.strictObject({ versionName: z.string(), summary: z.string(), verifiedAt: time, publishedAt: time, rolledBack: z.boolean() }).nullable(),
  releasedVersion: z.string().nullable().describe("해결 때 기록한 고객용 반영 버전"),
  satisfaction: z.strictObject({ rating: z.number().int().min(1).max(5), comment: z.string().nullable() }).nullable().optional(),
  closeReasonText: z.string().nullable().optional().describe("고객 계정에만"),
  can: z.array(z.string()).describe("지금 할 수 있는 동작. 예: reply, note, start, wait, resolve, confirm, reopen"),
  channel: z.enum(CHANNELS).optional().describe(staffOnly),
  requesterContact: z.enum(["account", "email", "none"]).optional().describe(staffOnly),
  replyEmail: z.string().nullable().optional().describe(staffOnly),
  classification: z.strictObject({ urgency: z.enum(URGENCIES), impact: z.enum(IMPACTS), priority: z.enum(PRIORITIES) }).optional().describe(staffOnly),
  sla: z
    .strictObject({ state: z.enum(["met", "paused", "breached", "warning", "on_track"]), dueAt: time.nullable() })
    .nullable()
    .optional()
    .describe(`${staffOnly} 가장 급한 미충족 기한. 정책이 없으면 null`),
  team: named.nullable().optional().describe(staffOnly),
  assignee: named.nullable().optional().describe(staffOnly),
  project: named.nullable().optional().describe(staffOnly),
  cycle: z.strictObject({ id: uuid, number: z.number().int(), status: z.enum(["open", "completed"]) }).nullable().optional().describe(staffOnly),
  task: z.strictObject({ id: uuid, title: z.string(), status: z.string() }).nullable().optional().describe(staffOnly),
  intakeReviewedAt: time.nullable().optional().describe(staffOnly),
  childTasks: z.array(z.strictObject({ id: uuid, title: z.string(), status: z.string() })).optional().describe(staffOnly),
  estimatedMinutes: z.number().int().positive().nullable().optional().describe(staffOnly),
  times: z
    .strictObject({
      firstAssignedAt: time.nullable().optional(),
      startedAt: time.nullable().optional(),
      firstResponseAt: time.nullable().optional(),
      resolvedAt: time.nullable(),
      closedAt: time.nullable(),
      waitingSince: time.nullable().optional(),
      waitingSeconds: z.number().int().optional(),
      timeSpentMinutes: z.number().int().optional(),
      firstResponseSeconds: z.number().int().nullable().optional(),
      resolutionSeconds: z.number().int().nullable().optional(),
    })
    .describe("고객 계정에는 resolvedAt, closedAt 만"),
  workSummary: z.strictObject({
    totalMinutes: z.number().int().nonnegative(),
    byPhase: z.array(z.strictObject({ phase: workPhase, minutes: z.number().int().positive() })),
    elapsedSeconds: z.number().int().nonnegative(),
    through: z.enum(["now", "resolved", "closed"]),
  }).describe("취소하지 않은 작업시간과 단계별 합계. 접수 후 실제 경과 시간"),
  reopenCount: z.number().int().optional().describe(staffOnly),
  reopenRequestedAt: time.nullable().optional().describe(staffOnly),
  drafts: z
    .array(z.strictObject({ id: uuid, body: z.string(), author: z.strictObject({ name: z.string() }), viaToken: z.boolean(), createdAt: time }))
    .optional()
    .describe("승인 대기 중인 초안. " + staffOnly),
  timeEntries: z
    .array(
      z.strictObject({
        id: uuid,
        workDate: day,
        minutes: z.number().int(),
        phase: workPhase,
        note: z.string(),
        user: named,
        editable: z.boolean(),
        voidedAt: time.nullable(),
        createdAt: time,
      }),
    )
    .optional()
    .describe(staffOnly),
  disposition: z
    .strictObject({
      id: uuid,
      reason: z.enum(["already_fixed", "config_change", "duplicate", "cannot_reproduce", "approval_rejected", "withdrawn", "invalid"]),
      category: z.enum(["resolving", "closing"]),
      decidedBy: z.strictObject({ name: z.string() }),
      decidedAt: time,
    })
    .nullable()
    .optional()
    .describe(staffOnly),
  development: z
    .strictObject({
      transfer: transferSchema.nullable().describe("가장 최근의 진행 중 이관(호환용, API 명세 23.3)"),
      transfers: z.array(transferSchema.extend({ label: z.string().nullable() })).describe("저장소별 진행 중·연결 이관"),
      transferTargets: z.array(z.strictObject({ id: uuid, label: z.string(), fullName: z.string(), isDefault: z.boolean() })).describe("이관할 수 있는 저장소"),
      history: z.array(z.strictObject({ id: uuid, status: z.string(), issueNumber: z.number().int().nullable(), repository: z.string().nullable(), createdAt: time })),
      resolutionPath: z.enum(["normal", "pending", "code_change"]).describe("pending 이면 해결할 수 없다(TRANSFER_PENDING)"),
      changeSet: z
        .strictObject({ version: z.number().int(), items: z.number().int(), ready: z.strictObject({ qa: z.boolean(), deploy: z.boolean() }) })
        .nullable()
        .describe("코드 변경 경로일 때. ready.deploy 가 거짓이면 해결할 수 없다(VERIFICATION_REQUIRED, API 명세 15.4)"),
    })
    .optional()
    .describe("GitHub 이관(API 명세 14.5). " + staffOnly),
  createdAt: time,
  updatedAt: time,
});

const draft = z.strictObject({ id: uuid, body: z.string(), status: z.enum(["pending", "approved", "discarded"]), createdAt: time });
const timeEntry = z.strictObject({ id: uuid, workDate: day, minutes: z.number().int(), phase: workPhase, note: z.string(), user: named, voidedAt: time.nullable(), createdAt: time });
const counts = z.record(z.string(), z.number().int());
export const queueSummary = z.strictObject({
  computedAt: time,
  timezone: z.string(),
  statusByTeam: z.array(z.strictObject({ team: named.nullable().describe("null 이면 팀 없음"), counts })),
  now: z.strictObject({
    open: z.number().int(),
    unassigned: z.number().int(),
    waiting: z.number().int(),
    slaWarning: z.number().int().describe("SLA 임박: 초과한 기한은 없고 경고 구간인 기한이 있는 열린 티켓"),
    slaBreached: z.number().int().describe("SLA 초과: 기한을 넘긴 열린 티켓"),
  }),
  age: counts.describe("접수 후 경과 구간별 미처리 건수: lt1d, 1to3d, 3to7d, 7to30d, gte30d"),
  today: z.strictObject({ created: z.number().int(), resolved: z.number().int() }),
  last7Days: z.array(z.strictObject({ date: day, created: z.number().int(), resolved: z.number().int() })),
  blocked: z.strictObject({ pendingDrafts: z.number().int(), reopenRequests: z.number().int(), transfers: z.number().int().describe("이관 확인 필요(needs_review, not_created)") }),
  byAssignee: z.array(z.strictObject({ assignee: named, counts })),
  links: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])).describe("각 숫자와 같은 조건의 목록 주소"),
});
const stage = z.enum(["planning", "development", "qa", "release", "notice", "done"]);
const project = z.strictObject({
  id: uuid,
  name: z.string(),
  isActive: z.boolean(),
  goal: z.string().nullable(),
  targetDate: day.nullable(),
  owner: z.strictObject({ name: z.string() }).nullable(),
  openTickets: z.number().int(),
  openTasks: z.number().int(),
  repositoryCount: z.number().int().describe("빠지지 않은 저장소 연결 수(API 명세 23.4)"),
  currentCycle: z.strictObject({ id: uuid, number: z.number().int(), stage }).nullable(),
});
const cycle = z.strictObject({
  id: uuid,
  number: z.number().int(),
  status: z.enum(["open", "completed"]),
  startedAt: time,
  completedAt: time.nullable(),
  scopeConfirmedAt: time.nullable(),
  scopeReason: z.string().nullable(),
  stage,
  confirmable: z.enum(["qa", "release", "notice"]).nullable().describe("근거 기록으로 넘길 수 있는 단계"),
  checks: z.unknown().describe("단계 계산에 쓴 값: 범위 확정, 작업 완료 수, 코드 변경 티켓 수, 티켓 종료 수, 근거 기록"),
  release: z
    .strictObject({ deployment: z.record(z.string(), z.unknown()), setBy: z.strictObject({ name: z.string() }), setAt: time.nullable(), valid: z.boolean() })
    .nullable()
    .describe("기본 저장소의 운영 반영 근거(호환용, API 명세 19.4·23.4). 롤백되면 valid 가 거짓"),
  releases: z
    .array(
      z.strictObject({
        repository: z.strictObject({ id: uuid, label: z.string(), fullName: z.string() }),
        deployment: z.record(z.string(), z.unknown()),
        setBy: z.strictObject({ name: z.string() }),
        setAt: time.nullable(),
        valid: z.boolean(),
      }),
    )
    .describe("저장소별 운영 반영 근거(API 명세 23.4)"),
  releaseTargets: z.array(z.strictObject({ id: uuid, label: z.string(), fullName: z.string() })).describe("주기의 대상 저장소: 주기 작업·티켓이 연결된 저장소"),
});
const repoRecord = z.strictObject({
  id: uuid,
  kind: z.string(),
  environment: z.string().nullable(),
  isProduction: z.boolean(),
  result: z.string(),
  version: z.string().nullable(),
  commitSha: z.string().nullable(),
  url: z.string().nullable(),
  occurredAt: time,
  rolledBackAt: time.nullable(),
});
const repositoryLink = z.strictObject({
  repository: z.strictObject({ id: uuid, fullName: z.string(), isPrivate: z.boolean() }),
  label: z.string().describe("프로젝트 안의 이름표(FE, BE, iOS 등)"),
  routingNotes: z.string().nullable().describe("저장소의 담당 기능과 경로. 티켓 분석의 참고 자료"),
  isDefault: z.boolean().describe("새 이관·작업 이슈의 기본 대상"),
  owners: z.array(named).describe("저장소 담당자(여러 명)"),
  usable: z.boolean(),
  issueImport: z.strictObject({ mode: z.enum(["off", "label", "milestone"]), value: z.string().nullable() }),
  counts: z.strictObject({ pendingTransfers: z.number().int(), linkedTransfers: z.number().int(), openTaskIssues: z.number().int(), checkFailures: z.number().int() }),
  lastProduction: repoRecord.nullable().describe("가장 최근의 운영 배포·롤백 기록"),
  version: z.number().int(),
  removedAt: time.nullable(),
  can: z.array(z.string()),
});
const projectDetail = z.strictObject({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  goal: z.string().nullable(),
  targetDate: day.nullable(),
  qaDate: day.nullable(),
  releaseDate: day.nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
  members: z.array(z.strictObject({ id: uuid, name: z.string(), role: z.enum(["owner", "member"]) })),
  repositories: z.array(repositoryLink).describe("저장소 연결(API 명세 23.1)"),
  repository: z.strictObject({ id: uuid, fullName: z.string(), usable: z.boolean() }).nullable().describe("기본 저장소(호환용, API 명세 23.4)"),
  githubProjectId: z.string().nullable().describe("이관 이슈를 등록할 GitHub Project(API 명세 19.1)"),
  canWrite: z.boolean(),
  canManage: z.boolean(),
  cycle: cycle.nullable(),
  pastCycles: z.array(z.strictObject({ id: uuid, number: z.number().int(), completedAt: time.nullable() })),
  counts: z.strictObject({ tasks: counts, openTickets: z.number().int(), backlogTickets: z.number().int(), backlogTasks: z.number().int() }),
  createdAt: time,
  updatedAt: time,
});
const task = z.strictObject({
  id: uuid,
  projectId: uuid,
  cycleId: uuid.nullable().describe("null 이면 백로그"),
  parentTicket: z.strictObject({ id: uuid, number: z.string(), title: z.string() }).nullable(),
  predecessor: z.strictObject({ id: uuid, title: z.string(), status: z.string() }).nullable(),
  title: z.string(),
  description: z.string().nullable(),
  assignee: named.nullable(),
  startDate: day.nullable(),
  dueDate: day.nullable(),
  status: z.enum(["todo", "in_progress", "done"]),
  progress: z.number().int(),
  version: z.number().int(),
  ticketCount: z.number().int(),
  github: z
    .strictObject({
      status: z.enum(["queued", "in_progress", "linked", "needs_review", "not_created", "disconnected"]),
      origin: z.enum(["created", "imported"]).describe("unknot에서 만든 이슈인지, GitHub에서 가져온 이슈인지"),
      issueNumber: z.number().int().nullable(),
      url: z.string().nullable(),
      issueState: z.enum(["open", "closed"]).nullable(),
      syncPausedReason: z.string().nullable(),
    })
    .nullable()
    .describe("연결된 GitHub 이슈(API 명세 19.5). 연결된 작업의 제목·완료 전환은 GitHub 기준"),
  createdAt: time,
  updatedAt: time,
});
const taskDetail = task.extend({
  work: z.object({
    sources: z.array(sourceInput), viewer: uuid, repositories: z.array(z.string()), missing: z.array(z.string()),
    events: z.array(z.object({ id: uuid, author: z.string(), createdAt: time, action: workInput,
      review: reviewSnapshot.optional(), recipient: z.string().optional(),
      evidence: z.enum(["self_reported", "github"]).optional().describe("검증·QA·리뷰 기록의 근거. self_reported 는 회원의 PC가 보고한 값으로 서버가 검증하지 않았다") })),
  }),
  tickets: z.array(z.strictObject({ id: uuid, number: z.string(), title: z.string(), status: z.enum(TICKET_STATUSES) })).describe("조회 범위 안의 연결된 티켓"),
});

export const ticketList = z.strictObject({ items: z.array(ticketSummary), nextCursor: z.string().nullable() });

export const uploadTicket = z.strictObject({
  uploadId: uuid,
  uploadUrl: z.string().describe("이 주소로 파일을 PUT 한다. 10분 동안 유효하다."),
  method: z.literal("PUT"),
  headers: z.record(z.string(), z.string()).describe("PUT 요청에 그대로 붙일 머리글"),
  expiresAt: time,
});

export const ticketOptions = z.strictObject({
  types: z.array(z.enum(TICKET_TYPES)),
  subtypes: z.array(z.strictObject({ code: z.string(), name: z.string() })),
  customers: z.array(named).describe("토큰 요청에서는 항상 비어 있다."),
  limits: z.strictObject({ maxAttachments: z.number().int(), maxFileBytes: z.number().int(), contentTypes: z.array(z.string()) }),
  account: z.strictObject({ name: z.string(), role: z.string() }).optional(),
  token: z.strictObject({ name: z.string(), scopes: z.array(z.string()), expiresAt: time }).optional(),
});

export const errorResponse = z.strictObject({
  error: z.strictObject({
    code: z.string().describe("오류 코드. 예: VALIDATION_FAILED, RESOURCE_NOT_FOUND, SCOPE_REQUIRED, RATE_LIMITED"),
    message: z.string(),
    fields: z.array(z.strictObject({ field: z.string(), code: z.string() })),
    retryAt: time.nullable(),
    scope: z.string().optional().describe("SCOPE_REQUIRED 일 때 필요한 허용 범위"),
  }),
  requestId: z.string(),
});

export type Operation = {
  method: "get" | "post" | "patch";
  /** 이 경로를 더한 단계. 없으면 M1. */
  since?: "M2" | "v0.26";
  path: string;
  operationId: string;
  summary: string;
  description?: string;
  scopes: TokenScope[];
  idempotent?: boolean;
  params?: { name: string; description: string }[];
  query?: { name: string; description: string; schema: z.ZodType }[];
  request?: { schema: z.ZodType; example: unknown };
  responses: Record<number, { description: string; schema?: z.ZodType }>;
  errors: number[];
};

export const OPERATIONS: Operation[] = [
  {
    method: "post",
    path: "/uploads",
    operationId: "createUpload",
    summary: "첨부 올리기 주소 받기",
    description: `파일을 올릴 주소를 받는다. 받은 주소로 파일을 PUT 한 뒤 uploadId 를 접수 요청에 넣는다. 파일당 ${MAX_FILE_BYTES / 1024 / 1024}MB, 형식: ${CONTENT_TYPES.join(", ")}.`,
    scopes: ["tickets:write"],
    request: { schema: uploadInput, example: { fileName: "screen.png", contentType: "image/png", sizeBytes: 48211 } },
    responses: { 201: { description: "올리기 주소", schema: uploadTicket } },
    errors: [400, 401, 403, 413, 422, 429],
  },
  {
    method: "post",
    path: "/tickets",
    operationId: "createTicket",
    summary: "티켓 접수",
    description:
      "토큰의 계정을 요청자로 티켓을 만든다. 같은 Idempotency-Key 로 같은 내용을 다시 보내면 새로 만들지 않고 처음 만든 티켓을 200 으로 준다. 직원 계정의 토큰은 customerId 를 보낼 수 없다.",
    scopes: ["tickets:write"],
    idempotent: true,
    request: {
      schema: portalTicketInput,
      example: { type: "bug", title: "저장이 안 됩니다", body: "저장 단추를 누르면 오류가 납니다.", reproSteps: "1. 문서를 연다 2. 저장을 누른다" },
    },
    responses: { 201: { description: "새로 만든 티켓", schema: ticketDetail }, 200: { description: "같은 키로 이미 만든 티켓", schema: ticketDetail } },
    errors: [400, 401, 403, 409, 422, 429],
  },
  {
    method: "get",
    path: "/tickets",
    operationId: "listTickets",
    summary: "티켓 목록",
    description: "토큰 계정의 조회 범위 안에서 최근 변경 순으로 준다.",
    scopes: ["tickets:read"],
    query: [
      { name: "scope", description: "mine(기본): 참여한 티켓, company: 내 고객사 전체(고객사 관리자), all: 조회 범위 전체(담당자·관리자)", schema: z.enum(["mine", "company", "all"]) },
      { name: "status", description: "쉼표로 여러 개", schema: z.string() },
      { name: "channel", description: "쉼표로 여러 개. scope=all 일 때만", schema: z.string() },
      { name: "intake", description: "scope=all에서 분류 대기(pending) 또는 미응답 요청자 답변(replied)", schema: z.enum(["pending", "replied"]) },
      { name: "query", description: "제목의 일부 또는 번호. 2자 이상", schema: z.string().min(2) },
      { name: "limit", description: "1 ~ 100, 기본 20", schema: z.number().int().min(1).max(100) },
      { name: "cursor", description: "앞 응답의 nextCursor", schema: z.string() },
    ],
    responses: { 200: { description: "목록", schema: ticketList } },
    errors: [400, 401, 403, 422, 429],
  },
  {
    method: "get",
    path: "/tickets/{ticketId}",
    operationId: "getTicket",
    summary: "티켓 상세",
    description: "조회 범위 밖의 티켓은 없는 티켓과 똑같이 404 다.",
    scopes: ["tickets:read"],
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    responses: { 200: { description: "티켓", schema: ticketDetail } },
    errors: [401, 403, 404, 429],
  },
  {
    method: "get",
    path: "/attachments/{attachmentId}",
    operationId: "downloadAttachment",
    summary: "첨부 내려받기",
    description: "60초 동안 유효한 내려받기 주소로 302 이동한다.",
    scopes: ["tickets:read"],
    params: [{ name: "attachmentId", description: "첨부 식별값(UUID)" }],
    responses: { 302: { description: "내려받기 주소로 이동(Location 머리글)" } },
    errors: [401, 403, 404, 429],
  },
  {
    method: "get",
    path: "/ticket-options",
    operationId: "getTicketOptions",
    summary: "접수 선택지와 토큰 정보",
    description: "접수할 때 고를 수 있는 값과 제한값, 이 토큰의 계정·허용 범위·만료일을 준다.",
    scopes: ["tickets:read", "tickets:write"],
    responses: { 200: { description: "선택지", schema: ticketOptions } },
    errors: [401, 403, 429],
  },
  // ── M2 (API 명세 13장) ──
  {
    since: "M2",
    method: "patch",
    path: "/tickets/{ticketId}",
    operationId: "updateTicket",
    summary: "분류·배정·연결 바꾸기",
    description: "담당자·관리자 계정만. expectedVersion 이 지금 버전과 다르면 409(VERSION_CONFLICT). 우선순위는 긴급도·영향도로 서버가 정한다.",
    scopes: ["tickets:write"],
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    request: { schema: updateTicketInput, example: { expectedVersion: 1, urgency: "high", impact: "medium" } },
    responses: { 200: { description: "바뀐 티켓", schema: ticketDetail } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "post",
    path: "/tickets/{ticketId}/messages",
    operationId: "addTicketMessage",
    summary: "답변·내부 메모 남기기",
    description:
      "내부 메모(visibility=internal)는 notes:write, 공개 답변은 tickets:write. 직원 계정의 토큰은 공개 답변을 남길 수 없다(403 TOKEN_NOT_ALLOWED, 초안을 쓴다). 고객 계정이 답변 대기 중에 답하면 처리 중으로 돌아간다.",
    scopes: ["tickets:write", "notes:write"],
    idempotent: true,
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    request: { schema: messageInput, example: { visibility: "internal", body: "로그를 확인했습니다." } },
    responses: {
      201: { description: "남긴 글과 티켓", schema: z.strictObject({ message: message.nullable(), ticket: ticketDetail }) },
      200: { description: "같은 키로 이미 남긴 글", schema: z.strictObject({ message: message.nullable(), ticket: ticketDetail }) },
    },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "post",
    path: "/tickets/{ticketId}/transitions",
    operationId: "transitionTicket",
    summary: "상태 바꾸기",
    description: "직원 계정의 토큰은 start, wait 만, 고객 계정의 토큰은 confirm, reopen 만 된다. wait·resolve·reopen 은 message 가 필요하다.",
    scopes: ["tickets:write"],
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    request: { schema: transitionInput, example: { action: "start", expectedVersion: 1 } },
    responses: { 200: { description: "바뀐 티켓", schema: ticketDetail } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "post",
    path: "/tickets/{ticketId}/drafts",
    operationId: "createReplyDraft",
    summary: "공개 답변 초안 만들기",
    description: "담당자가 화면에서 승인해야 공개 답변이 된다. 담당자·관리자 계정만.",
    scopes: ["notes:write"],
    idempotent: true,
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    request: { schema: draftInput, example: { body: "확인 결과 설정 문제였습니다. 아래 순서로 바꿔 주세요." } },
    responses: { 201: { description: "만든 초안", schema: draft }, 200: { description: "같은 키로 이미 만든 초안", schema: draft } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "post",
    path: "/tickets/{ticketId}/time-entries",
    operationId: "logTime",
    summary: "투입시간 기록",
    description: "담당자·관리자 계정만. 작업일은 오늘부터 90일 전까지(조직 시간대).",
    scopes: ["tickets:write"],
    params: [{ name: "ticketId", description: "티켓 식별값(UUID)" }],
    request: { schema: timeEntryInput, example: { workDate: "2026-12-10", minutes: 30, phase: "analysis", note: "재현 및 원인 확인" } },
    responses: { 201: { description: "기록", schema: timeEntry } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "get",
    path: "/queue-summary",
    operationId: "getQueueSummary",
    summary: "운영 현황",
    description: "담당자·관리자 계정만. 숫자마다 같은 조건의 목록 주소(links)를 준다.",
    scopes: ["tickets:read"],
    query: [
      { name: "team", description: "팀 ID 또는 none", schema: z.string() },
      { name: "customer", description: "고객사 ID 또는 none", schema: z.string() },
      { name: "type", description: "유형. 쉼표로 여러 개", schema: z.string() },
    ],
    responses: { 200: { description: "현황", schema: queueSummary } },
    errors: [401, 403, 422, 429],
  },
  {
    since: "M2",
    method: "get",
    path: "/projects",
    operationId: "listProjects",
    summary: "프로젝트 목록",
    scopes: ["projects:read"],
    query: [{ name: "active", description: "true 또는 false", schema: z.enum(["true", "false"]) }],
    responses: { 200: { description: "목록", schema: z.strictObject({ items: z.array(project) }) } },
    errors: [401, 403, 429],
  },
  {
    since: "M2",
    method: "get",
    path: "/projects/{projectId}",
    operationId: "getProject",
    summary: "프로젝트 개요",
    description: "진행 중 주기와 그 단계 계산 결과를 함께 준다.",
    scopes: ["projects:read"],
    params: [{ name: "projectId", description: "프로젝트 식별값(UUID)" }],
    responses: { 200: { description: "개요", schema: projectDetail } },
    errors: [401, 403, 404, 429],
  },
  {
    since: "v0.26",
    method: "get",
    path: "/projects/{projectId}/repositories",
    operationId: "listProjectRepositories",
    summary: "프로젝트 저장소 연결 목록",
    description: "기본 저장소 먼저, 그다음 이름표 순. 저장소마다 담당자, 진행 중 이관 수, 마지막 운영 배포를 준다.",
    scopes: ["projects:read"],
    params: [{ name: "projectId", description: "프로젝트 식별값(UUID)" }],
    query: [{ name: "includeRemoved", description: "true 면 뺀 연결도 준다", schema: z.enum(["true", "false"]) }],
    responses: { 200: { description: "목록", schema: z.strictObject({ items: z.array(repositoryLink) }) } },
    errors: [401, 403, 404, 429],
  },
  {
    since: "v0.26",
    method: "get",
    path: "/projects/{projectId}/repositories/{repositoryId}",
    operationId: "getProjectRepository",
    summary: "프로젝트 저장소 연결 하나",
    scopes: ["projects:read"],
    params: [
      { name: "projectId", description: "프로젝트 식별값(UUID)" },
      { name: "repositoryId", description: "저장소 식별값(UUID)" },
    ],
    responses: { 200: { description: "저장소 연결", schema: repositoryLink } },
    errors: [401, 403, 404, 429],
  },
  {
    since: "v0.26",
    method: "get",
    path: "/projects/{projectId}/repositories/{repositoryId}/transfers",
    operationId: "listRepositoryTransfers",
    summary: "저장소에 이관된 티켓",
    description: "이관 갱신 내림차순. 항목마다 티켓, 이관(이슈·PR), 이 저장소의 운영 반영 상태(deploy)를 준다. 볼 수 있는 티켓만 나온다.",
    scopes: ["projects:read"],
    params: [
      { name: "projectId", description: "프로젝트 식별값(UUID)" },
      { name: "repositoryId", description: "저장소 식별값(UUID)" },
    ],
    query: [
      { name: "status", description: "이관 상태. 쉼표로 여러 값", schema: z.string() },
      { name: "limit", description: "1~100", schema: z.string() },
      { name: "cursor", description: "다음 쪽 커서", schema: z.string() },
    ],
    responses: { 200: { description: "목록", schema: z.strictObject({ items: z.array(z.record(z.string(), z.unknown())), nextCursor: z.string().nullable() }) } },
    errors: [401, 403, 404, 422, 429],
  },
  {
    since: "v0.26",
    method: "get",
    path: "/projects/{projectId}/repositories/{repositoryId}/task-issues",
    operationId: "listRepositoryTaskIssues",
    summary: "저장소에 연결된 작업 이슈",
    scopes: ["projects:read"],
    params: [
      { name: "projectId", description: "프로젝트 식별값(UUID)" },
      { name: "repositoryId", description: "저장소 식별값(UUID)" },
    ],
    query: [
      { name: "limit", description: "1~100", schema: z.string() },
      { name: "cursor", description: "다음 쪽 커서", schema: z.string() },
    ],
    responses: { 200: { description: "목록", schema: z.strictObject({ items: z.array(z.record(z.string(), z.unknown())), nextCursor: z.string().nullable() }) } },
    errors: [401, 403, 404, 429],
  },
  {
    since: "M2",
    method: "get",
    path: "/projects/{projectId}/tasks",
    operationId: "listTasks",
    summary: "작업 목록",
    scopes: ["projects:read"],
    params: [{ name: "projectId", description: "프로젝트 식별값(UUID)" }],
    query: [
      { name: "status", description: "todo, in_progress, done", schema: z.enum(["todo", "in_progress", "done"]) },
      { name: "cycle", description: "주기 ID 또는 backlog", schema: z.string() },
    ],
    responses: { 200: { description: "목록", schema: z.strictObject({ items: z.array(task), truncated: z.boolean().optional().describe("2,000건을 넘어 끝난 작업부터 잘렸으면 true") }) } },
    errors: [401, 403, 404, 422, 429],
  },
  {
    since: "M2",
    method: "post",
    path: "/projects/{projectId}/tasks",
    operationId: "createTask",
    summary: "작업 등록",
    description: "관리자와 프로젝트 구성원만. 토큰으로 부를 때는 Idempotency-Key 가 필요하다.",
    scopes: ["projects:write"],
    idempotent: true,
    params: [{ name: "projectId", description: "프로젝트 식별값(UUID)" }],
    request: { schema: taskInput, example: { title: "로그인 화면 오류 수정", dueDate: "2026-12-20" } },
    responses: { 201: { description: "만든 작업", schema: task }, 200: { description: "같은 키로 이미 만든 작업", schema: task } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
  {
    since: "M2",
    method: "get",
    path: "/tasks/{taskId}",
    operationId: "getTask",
    summary: "작업 상세",
    scopes: ["projects:read"],
    params: [{ name: "taskId", description: "작업 식별값(UUID)" }],
    responses: { 200: { description: "작업", schema: taskDetail } },
    errors: [401, 403, 404, 429],
  },
  {
    since: "M2",
    method: "patch",
    path: "/tasks/{taskId}",
    operationId: "updateTask",
    summary: "작업 바꾸기",
    description: "expectedVersion 이 다르면 409. 완료로 바꾸면 진척률은 100.",
    scopes: ["projects:write"],
    params: [{ name: "taskId", description: "작업 식별값(UUID)" }],
    request: { schema: taskPatch, example: { expectedVersion: 1, status: "in_progress", progress: 30 } },
    responses: { 200: { description: "바뀐 작업", schema: taskDetail } },
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
];

const ERROR_TEXT: Record<number, string> = {
  400: "요청 형식 오류(INVALID_REQUEST)",
  401: "토큰이 없거나 만료·폐기됨(AUTH_REQUIRED)",
  403: "허용 범위 부족(SCOPE_REQUIRED) 또는 토큰으로 할 수 없는 동작(TOKEN_NOT_ALLOWED, ACTION_NOT_ALLOWED)",
  404: "없거나 조회 범위 밖(RESOURCE_NOT_FOUND)",
  409: "같은 키에 다른 내용(IDEMPOTENCY_CONFLICT), 버전 충돌(VERSION_CONFLICT), 지금 상태에서 할 수 없는 동작(INVALID_TRANSITION, TICKET_CLOSED)",
  413: "파일이 너무 큼(FILE_TOO_LARGE)",
  422: "입력값 오류(VALIDATION_FAILED, UPLOAD_NOT_READY). error.fields 에 칸별 코드",
  429: "요청 한도 초과(RATE_LIMITED). error.retryAt 이후에 다시 시도",
};

const jsonSchema = (schema: z.ZodType, io: "input" | "output") => {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Record<string, unknown>;
  void _dialect;
  return rest;
};

/** OpenAPI 3.1 계약 문서. */
export function buildOpenApi(options: { version: string; serverUrl: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPERATIONS) {
    const responses: Record<string, unknown> = {};
    for (const [status, response] of Object.entries(op.responses)) {
      responses[status] = {
        description: response.description,
        ...(response.schema ? { content: { "application/json": { schema: jsonSchema(response.schema, "output") } } } : {}),
      };
    }
    for (const status of op.errors) {
      responses[status] = { description: ERROR_TEXT[status], content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
    }
    (paths[op.path] ??= {})[op.method] = {
      operationId: op.operationId,
      summary: op.summary,
      description: `${op.description ?? ""}\n\n필요한 허용 범위: ${op.scopes.map((scope) => `\`${scope}\``).join(" 또는 ")}`.trim(),
      security: [{ bearer: [] }],
      "x-unknot-scopes": op.scopes,
      parameters: [
        ...(op.params ?? []).map((param) => ({ name: param.name, in: "path", required: true, description: param.description, schema: { type: "string", format: "uuid" } })),
        ...(op.query ?? []).map((param) => ({ name: param.name, in: "query", required: false, description: param.description, schema: jsonSchema(param.schema, "input") })),
        ...(op.idempotent
          ? [{ name: "Idempotency-Key", in: "header", required: true, description: "제출 키(8 ~ 100자). 같은 접수를 다시 보낼 때 같은 값을 쓴다.", schema: { type: "string", minLength: 8, maxLength: 100 } }]
          : []),
      ],
      ...(op.request
        ? { requestBody: { required: true, content: { "application/json": { schema: jsonSchema(op.request.schema, "input"), example: op.request.example } } } }
        : {}),
      responses,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "unknot 연동 API",
      version: options.version,
      description: [
        "unknot의 티켓을 외부 서비스에서 접수·조회하고, 담당자 업무(메모, 상태, 투입시간, 프로젝트 작업)를 처리하는 API다.",
        "",
        "- 인증: `Authorization: Bearer unk_…`. 토큰은 unknot 화면에서 발급한다.",
        "- 토큰은 그 계정이 화면에서 볼 수 있는 것만 본다. 허용 범위(`tickets:read`, `tickets:write`, `notes:write`, `projects:read`, `projects:write`)가 없는 동작은 403 이다.",
        "- 요청 한도: 토큰당 1분에 120회. 넘으면 429 와 `error.retryAt`.",
        "- 정의하지 않은 필드를 보내면 400 이다.",
        "- 이 문서의 필드는 지우거나 뜻을 바꾸지 않고 더하기만 한다.",
      ].join("\n"),
    },
    servers: [{ url: options.serverUrl }],
    security: [{ bearer: [] }],
    paths,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "unknot API 토큰" } },
      schemas: { Error: jsonSchema(errorResponse, "output") },
    },
  };
}
