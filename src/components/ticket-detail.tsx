"use client";

import {
  Button, ComboBox, ContentSwitcher, DismissibleTag, InlineNotification, Search, SkeletonText, Stack, Switch, Tag, TextArea,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import type { TicketRelease } from "@/lib/ticket-release";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AttachmentLinks, AttachmentPicker, useUploads, type AttachmentView, type UploadLimits } from "@/components/attachments";
import { ResultToast, type ResultNotice } from "@/components/result-toast";
import { failureLine } from "@/lib/failure";
import { useVisible } from "@/lib/use-visible";
import {
  api, ApiFailure, CONFLICT_TEXT, CUSTOMER_STATUS_NAMES, dateTime, DEADLINE_KIND_NAMES, DEPLOY_RESULT_NAMES, failureText, isConflict, ISSUE_STATE_NAMES, LINK_KIND_NAMES, newKey,
  DISPOSITION_NAMES, PR_STATE_NAMES, PRIORITY_NAMES, QA_RESULT_NAMES, STATUS_NAMES, TRANSFER_ERROR_NAMES, TRANSFER_STATUS_NAMES,
} from "@/lib/api";

// ── 응답 모양(서버 detailOf, API 명세 13.2) ─────────────────────

export type Message = {
  id: string;
  visibility: "public" | "internal";
  purpose: string;
  body: string;
  author: { name: string; isMe: boolean } | null;
  attachments: AttachmentView[];
  /** 메일 회신으로 붙은 답변이면 "email"(API 명세 17.4). */
  via?: string;
  createdAt: string;
};
export type Participant = { id: string; name: string; role: "requester" | "participant"; email?: string | null; removable: boolean };
export type TimelineEvent = { kind: string; occurredAt: string; actor: { name: string; isMe: boolean } | null; detail?: Record<string, unknown> };
export type BaseDetail = {
  id: string;
  number: string;
  title: string;
  body: string;
  type: string;
  subtype: { code: string; name: string } | null;
  environment: string | null;
  reproSteps: string | null;
  expectedResult: string | null;
  doneCriteria: string | null;
  status: string;
  customerStatus: string;
  version: number;
  customer: { id: string; name: string } | null;
  requester: { name: string; isMe: boolean } | null;
  attachments: AttachmentView[];
  messages: Message[];
  participants: Participant[];
  timeline: TimelineEvent[];
  closeReason: string | null;
  releaseUpdate?: TicketRelease | null;
  can: string[];
  createdAt: string;
  updatedAt: string;
};

// ── 읽기와 바꾸기 ───────────────────────────────────────────────

/**
 * 티켓 하나를 읽고, 바꾸는 요청의 결과(상세)로 화면을 갈아 끼운다.
 * 버전 충돌이면 최신 내용을 다시 읽고 알린다. 입력 중인 내용은 각 칸이 그대로 갖고 있다.
 *
 * - 바꾸는 요청은 한 번에 하나만 보낸다(`busy`). 끝나기 전에 다시 누르면 버린다.
 * - 한 번 읽은 뒤에는 다시 읽기가 실패해도 화면을 지우지 않는다. 쓰던 글이 사라지지 않게 알림만 띄운다.
 *   없어졌거나 더는 볼 수 없는 티켓(404·403)만 화면을 대신한다.
 * - 다른 탭에 갔다 돌아오면 조용히 다시 읽는다(그 사이 다른 사람이 바꾼 내용을 본다).
 */
export function useTicket<T extends BaseDetail>(ticketId: string) {
  const [ticket, setTicketState] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<ResultNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const loaded = useRef(false);
  // 읽기 요청의 순번. 늦게 온 옛 응답이 새 내용을 덮지 않게 한다.
  const turn = useRef(0);

  /** 바꾼 결과로 갈아 끼운다. 그 전에 보낸 읽기의 응답은 버린다. */
  const setTicket = useCallback((next: T) => {
    turn.current += 1;
    loaded.current = true;
    setTicketState(next);
    setError(null);
  }, []);

  const read = useCallback(
    (quiet: boolean) => {
      const mine = ++turn.current;
      return api<T>("GET", `/tickets/${ticketId}`).then(
        (next) => {
          if (mine !== turn.current) return;
          loaded.current = true;
          setTicketState(next);
          setError(null);
        },
        (failure) => {
          if (mine !== turn.current) return;
          const gone = failure instanceof ApiFailure && (failure.status === 404 || failure.status === 403);
          if (!loaded.current || gone) setError(failure);
          else if (!quiet) setNote({ kind: "warning", text: `최신 내용을 다시 읽지 못했습니다. ${failureText(failure)}` });
        },
      );
    },
    [ticketId],
  );
  const reload = useCallback(() => read(false), [read]);
  /** 주기적으로 또는 탭에 돌아왔을 때의 다시 읽기. 실패해도 알리지 않고 다음에 다시 읽는다. */
  const refresh = useCallback(() => read(true), [read]);
  useEffect(() => {
    void read(false);
  }, [read]);
  useVisible(refresh);

  const run = useCallback(
    async (action: () => Promise<T | void>, done?: string) => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      setNote(null);
      try {
        const next = await action();
        if (next) setTicket(next);
        else await reload();
        if (done) setNote({ kind: "success", text: done });
        return true;
      } catch (failure) {
        if (isConflict(failure)) {
          await reload();
          setNote({ kind: "warning", text: CONFLICT_TEXT });
        } else setNote({ kind: "error", text: failureLine(failure) });
        return false;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [reload, setTicket],
  );
  const toast = <ResultToast notice={note} onDismiss={() => setNote(null)} />;
  return { ticket, setTicket, error, reload, refresh, run, busy, toast };
}

/** 없는 티켓이거나 볼 수 없는 티켓. */
export function TicketLoadError({ error, backHref }: { error: unknown; backHref: string }) {
  const missing = error instanceof ApiFailure && error.status === 404;
  return (
    <div>
      <InlineNotification kind={missing ? "info" : "error"} lowContrast hideCloseButton title={missing ? "티켓을 찾을 수 없습니다." : failureText(error)} subtitle={missing ? "없는 티켓이거나 볼 수 있는 범위가 아닙니다." : undefined} />
      <Link className="cds--link mt-4 inline-block" href={backHref}>
        목록으로
      </Link>
    </div>
  );
}

export const TicketSkeleton = () => <SkeletonText paragraph lineCount={8} />;

// ── 요청 내용 ───────────────────────────────────────────────────

function TextSection({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <section className="mt-6 first:mt-0">
      <h2 className="mb-1 text-sm font-semibold">{title}</h2>
      {/* 요청자가 쓴 글은 글자 그대로 보여 준다. */}
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
    </section>
  );
}

/** 접수할 때 적은 내용과 첨부. 유형에 맞지 않는 칸은 숨긴다(API 명세 13.3). */
export function RequestBody({ ticket }: { ticket: BaseDetail }) {
  const bug = ticket.type === "bug";
  const improvement = ticket.type === "improvement";
  return (
    <div>
      <TextSection title="내용" text={ticket.body} />
      {bug ? <TextSection title="재현 방법" text={ticket.reproSteps} /> : null}
      {bug ? <TextSection title="환경" text={ticket.environment} /> : null}
      {bug || improvement ? <TextSection title="기대한 결과" text={ticket.expectedResult} /> : null}
      {improvement ? <TextSection title="완료 기준" text={ticket.doneCriteria} /> : null}
      {ticket.attachments.length ? (
        <section className="mt-6">
          <h2 className="text-sm font-semibold">첨부</h2>
          <AttachmentLinks files={ticket.attachments} />
        </section>
      ) : null}
    </div>
  );
}

// ── 대화 ────────────────────────────────────────────────────────

const PURPOSE_NAMES: Record<string, string> = {
  waiting: "답변 요청",
  resolution: "해결 안내",
  reopen: "재오픈 사유",
  reopen_request: "재오픈 요청",
  system: "자동 안내",
};

/** 대화. 담당자 화면에서는 내부 메모를 노란 바탕과 표시로 공개 답변과 구분한다. */
export function Conversation({ messages, staff }: { messages: Message[]; staff: boolean }) {
  if (!messages.length) return <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">아직 주고받은 글이 없습니다.</p>;
  return (
    <ol className="space-y-3">
      {messages.map((message) => {
        const internal = message.visibility === "internal";
        return (
          <li key={message.id} id={`message-${message.id}`} className={`scroll-mt-16 border-l-4 p-4 ${internal ? "border-(--cds-support-warning) bg-app-note-tint" : message.author?.isMe ? "border-(--cds-link-primary) bg-app-info-tint" : "border-app-border bg-app-surface-muted"}`}>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">{message.author ? `${message.author.name}${message.author.isMe ? " (나)" : ""}` : "unknot"}</span>
              {staff ? (
                <Tag size="sm" type={internal ? "warm-gray" : "blue"}>
                  {internal ? "내부 메모 · 고객에게 보이지 않음" : "고객에게 공개"}
                </Tag>
              ) : null}
              {staff && message.via === "email" ? (
                <Tag size="sm" type="purple">
                  메일로 받음
                </Tag>
              ) : null}
              {PURPOSE_NAMES[message.purpose] ? (
                <Tag size="sm" type="outline">
                  {PURPOSE_NAMES[message.purpose]}
                </Tag>
              ) : null}
              <span className="text-(--cds-text-secondary)">{dateTime(message.createdAt)}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
            <AttachmentLinks files={message.attachments} />
          </li>
        );
      })}
    </ol>
  );
}

// ── 진행 내역 ───────────────────────────────────────────────────

const EVENT_NAMES: Record<string, string> = {
  created: "접수됨",
  classified: "분류 변경",
  assigned: "배정 변경",
  status_changed: "상태 변경",
  participant_added: "참여자 추가",
  participant_removed: "참여자 제외",
  project_linked: "프로젝트 연결 변경",
  cycle_changed: "주기 변경",
  task_linked: "작업 연결 변경",
  time_logged: "투입시간 기록",
  draft_approved: "답변 초안 승인",
  draft_discarded: "답변 초안 버림",
  reopen_requested: "재오픈 요청",
  reopen_request_dismissed: "재오픈 요청 거절",
  reminder_sent: "답변 요청 다시 알림",
  // M3 GitHub 이관(코드·상태 정의서 10.4)
  transfer_requested: "GitHub 이관 요청",
  transfer_linked: "GitHub 이슈 연결",
  transfer_failed: "GitHub 이관 실패",
  transfer_unlinked: "GitHub 이슈 연결 해제",
  issue_state_changed: "GitHub 이슈 상태 변경",
  pull_request_changed: "PR 상태 변경",
  // M4 QA·운영 반영(코드·상태 정의서 11.3)
  change_set_changed: "변경 집합 변경",
  qa_recorded: "QA 결과 기록",
  deploy_verified: "운영 반영 확인",
  // M7 SLA(코드·상태 정의서 14.4)
  sla_warning: "SLA 기한 임박",
  sla_breached: "SLA 기한 초과",
  // M8 배포(코드·상태 정의서 15.4)
  deployment_rolled_back: "운영 배포 롤백",
  // M9 운영 장애·문제(코드·상태 정의서 16.2·16.3)
  monitoring_alert: "반복 경보",
  monitoring_resolved: "경보 해소",
  problem_linked: "문제에 연결",
  problem_unlinked: "문제 연결 해제",
  relation_added: "관계 추가",
  relation_removed: "관계 해제",
  disposition_recorded: "배포 없는 처분",
  approval_requested: "사전 승인 요청",
  approval_decided: "사전 승인 판단",
};

const CHANGE_CAUSE_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  merged: (d) => `PR #${d.prNumber} 병합`,
  excluded: (d) => `PR #${d.prNumber} 제외`,
  ref_added: (d) => `${d.kind === "commit" ? "커밋" : "릴리스"} ${d.reference} 추가`,
  reopened: () => "재오픈",
};

/** 개발 이력의 한 줄 설명. 상세 칸이 비어 있으면 빈 글자. */
function developmentText(kind: string, d: Record<string, unknown>) {
  const name = (table: Record<string, string>, value: unknown) => (value ? (table[String(value)] ?? String(value)) : "");
  switch (kind) {
    case "transfer_requested":
      return d.repository ? String(d.repository) : "";
    case "transfer_linked":
      return d.issueNumber ? `#${d.issueNumber}${d.kind ? ` · ${name(LINK_KIND_NAMES, d.kind)}` : ""}` : "";
    case "transfer_failed":
      return [name(TRANSFER_STATUS_NAMES, d.status), name(TRANSFER_ERROR_NAMES, d.errorKind), d.confirmed ? "관리자가 미생성 확정" : ""].filter(Boolean).join(" · ");
    case "transfer_unlinked":
      return [d.issueNumber ? `#${d.issueNumber}` : "", d.reason ? String(d.reason) : ""].filter(Boolean).join(" · ");
    case "issue_state_changed":
      return d.to ? `#${d.issueNumber} ${name(ISSUE_STATE_NAMES, d.from) || "—"} → ${name(ISSUE_STATE_NAMES, d.to)}` : "";
    case "pull_request_changed":
      return d.prNumber ? `PR #${d.prNumber} ${d.from ? `${name(PR_STATE_NAMES, d.from)} → ` : "연결 · "}${name(PR_STATE_NAMES, d.to)}` : "";
    case "change_set_changed":
      return [d.version ? `버전 ${d.version}` : "", typeof d.cause === "string" && CHANGE_CAUSE_TEXT[d.cause] ? CHANGE_CAUSE_TEXT[d.cause](d) : ""].filter(Boolean).join(" · ");
    case "qa_recorded":
      return [name(QA_RESULT_NAMES, d.result), d.version ? `변경 집합 버전 ${d.version}` : ""].filter(Boolean).join(" · ");
    case "sla_warning":
    case "sla_breached":
      return [name(DEADLINE_KIND_NAMES, d.deadline), d.dueAt ? `기한 ${dateTime(String(d.dueAt))}` : ""].filter(Boolean).join(" · ");
    case "deploy_verified":
      return [name(DEPLOY_RESULT_NAMES, d.result), d.versionRef ? String(d.versionRef) : ""].filter(Boolean).join(" · ");
    case "monitoring_alert":
      return [typeof d.count === "number" ? `${d.count}회` : "", d.source ? String(d.source) : "", d.occurredAt ? `발생 ${dateTime(String(d.occurredAt))}` : ""].filter(Boolean).join(" · ");
    case "monitoring_resolved":
      return [d.source ? String(d.source) : "", d.occurredAt ? `해소 ${dateTime(String(d.occurredAt))}` : ""].filter(Boolean).join(" · ");
    case "problem_linked":
    case "problem_unlinked":
      return d.number ? `문제 ${String(d.number)}` : "";
    case "relation_added":
    case "relation_removed":
      // 이 티켓이 중복이면 상대는 대표, 이 티켓이 대표면 상대는 중복이다.
      return d.other ? `${d.kind !== "duplicate" ? "관련 티켓" : d.role === "duplicate" ? "대표 티켓" : "중복 티켓"} ${String(d.other)}` : d.kind === "duplicate" ? "같은 문제(중복) 관계" : d.kind ? "관련 관계" : "";
    case "disposition_recorded":
      return name(DISPOSITION_NAMES, d.reason);
    case "approval_decided":
      return [d.decision === "approved" ? "승인" : d.decision === "rejected" ? "거절" : "", d.reason ? `사유: ${String(d.reason)}` : ""].filter(Boolean).join(" · ");
    case "deployment_rolled_back":
      return [d.environment ? String(d.environment) : "", d.version ? String(d.version) : "", "이 배포를 근거로 한 운영 반영 확인은 반영 취소됨으로 바뀜"].filter(Boolean).join(" · ");
    default:
      return "";
  }
}

function eventText(event: TimelineEvent, staff: boolean) {
  const d = event.detail ?? {};
  if (event.kind === "status_changed" && d.from && d.to) {
    const names = staff ? STATUS_NAMES : CUSTOMER_STATUS_NAMES;
    return `${names[String(d.from)] ?? d.from} → ${names[String(d.to)] ?? d.to}${d.action === "no_response" ? " (무응답)" : ""}`;
  }
  if (event.kind === "classified") {
    const from = d.from as { priority?: string } | undefined;
    const to = d.to as { priority?: string } | undefined;
    if (from?.priority && to?.priority && from.priority !== to.priority) return `우선순위 ${PRIORITY_NAMES[from.priority]} → ${PRIORITY_NAMES[to.priority]}`;
  }
  if (event.kind === "time_logged" && typeof d.minutes === "number") return d.voided ? `${d.minutes}분 기록 취소` : `${d.minutes}분`;
  if (event.kind === "cycle_changed" && d.reason === "reopened_after_cycle") return "완료된 주기에서 백로그로";
  return developmentText(event.kind, d);
}

export function Timeline({ events, staff }: { events: TimelineEvent[]; staff: boolean }) {
  return (
    <ol className="border-l border-app-border pl-4 text-sm">
      {events.map((event, index) => {
        const extra = eventText(event, staff);
        return (
          <li key={index} className="py-1">
            <span>{EVENT_NAMES[event.kind] ?? event.kind}</span>
            {extra ? <span className="ml-1">· {extra}</span> : null}
            <span className="ml-2 text-(--cds-text-secondary)">
              {dateTime(event.occurredAt)}
              {event.actor ? ` · ${event.actor.name}` : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ── 공통 틀 ─────────────────────────────────────────────────────

export function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="bg-app-surface-muted p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="py-1.5">
          <dt className="text-xs text-(--cds-text-secondary)">{label}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 글이 꼭 필요한 동작의 확인 창(대기 사유, 해결 안내, 재오픈 사유 등). 실패해도 입력은 남긴다. */
export function ReasonModal(props: {
  open: boolean;
  heading: string;
  label?: string;
  helper?: string;
  submitText: string;
  danger?: boolean;
  initial?: string;
  feedback?: ReactNode;
  onClose(): void;
  onSubmit(text: string): Promise<boolean>;
}) {
  const [text, setText] = useState(props.initial ?? "");
  const [busy, setBusy] = useState(false);
  const needsText = !!props.label;
  return (
    <Modal
      open={props.open}
      danger={props.danger}
      modalHeading={props.heading}
      primaryButtonText={props.submitText}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || (needsText && !text.trim())}
      onRequestClose={props.onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const ok = await props.onSubmit(text.trim());
        setBusy(false);
        if (ok) setText("");
      }}
    >
      {needsText ? (
        <TextArea id="reason-text" labelText={props.label} helperText={props.helper} rows={5} maxCount={20000} enableCounter value={text} onChange={(e) => setText(e.target.value)} />
      ) : (
        <p className="text-sm">{props.helper}</p>
      )}
      {props.feedback}
    </Modal>
  );
}

// ── 참여자 ──────────────────────────────────────────────────────

type Candidate = { id: string; name: string; email: string | null };

/** 참여자 목록과 추가·제외(API 명세 13.6). 요청자는 뺄 수 없고, 고객은 자기가 넣은 사람만 뺀다. */
export function Participants({ ticket, staff, onChange }: { ticket: BaseDetail; staff: boolean; onChange(action: () => Promise<BaseDetail>, done: string): Promise<boolean> }) {
  const canAdd = ticket.can.includes("add_participant");
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [searchError, setSearchError] = useState("");
  const [pending, setPending] = useState(false);
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2) return;
    // 검색어가 바뀐 뒤에 온 옛 응답은 버린다(늦게 온 "ki" 결과가 "kim" 결과를 덮지 않는다).
    let live = true;
    // 입력이 멈추면 찾는다.
    const timer = setTimeout(() => {
      api<{ items: Candidate[] }>("GET", `/tickets/${ticket.id}/participant-candidates?query=${encodeURIComponent(term)}`).then(
        (page) => {
          if (!live) return;
          setCandidates(page.items);
          setSearchError("");
        },
        (failure) => live && setSearchError(failureText(failure)),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term, ticket.id]);
  // 넣기·빼기는 한 번에 하나만 보낸다.
  const change = async (action: () => Promise<BaseDetail>, done: string) => {
    if (pending) return false;
    setPending(true);
    try {
      return await onChange(action, done);
    } finally {
      setPending(false);
    }
  };

  return (
    <Panel title={`참여자 ${ticket.participants.length}명`}>
      <ul className="text-sm">
        {ticket.participants.map((person) => (
          <li key={person.id} className="flex items-center justify-between gap-2 py-1">
            <span className="min-w-0 break-words">
              {person.name}
              {person.role === "requester" ? <span className="ml-1 text-xs text-(--cds-text-secondary)">요청자</span> : null}
              {staff && person.email ? <span className="block text-xs text-(--cds-text-secondary)">{person.email}</span> : null}
            </span>
            {person.removable ? (
              <Button kind="ghost" size="sm" disabled={pending} onClick={() => void change(() => api<BaseDetail>("DELETE", `/tickets/${ticket.id}/participants/${person.id}`), `${person.name}님을 참여자에서 뺐습니다.`)}>
                빼기
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canAdd ? (
        <div className="mt-3">
          <Search
            id="participant-search"
            size="sm"
            labelText="참여자 추가"
            placeholder="이름 또는 이메일 2자 이상"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value.trim().length < 2) setCandidates(null);
            }}
          />
          {searchError ? <p className="mt-1 text-xs text-app-danger">{searchError}</p> : null}
          {term.length >= 2 && candidates ? (
            candidates.length ? (
              <ul className="mt-1 bg-app-surface text-sm">
                {candidates.map((person) => (
                  <li key={person.id} className="flex items-center justify-between gap-2 border-b border-(--cds-border-subtle-00) px-2 py-1">
                    <span className="min-w-0 break-words">
                      {person.name}
                      {person.email ? <span className="block text-xs text-(--cds-text-secondary)">{person.email}</span> : null}
                    </span>
                    <Button
                      kind="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={async () => {
                        if (await change(() => api<BaseDetail>("POST", `/tickets/${ticket.id}/participants`, { body: { userId: person.id } }), `${person.name}님을 참여자로 넣었습니다.`)) {
                          setQuery("");
                          setCandidates(null);
                        }
                      }}
                    >
                      추가
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-(--cds-text-secondary)">{staff ? "넣을 수 있는 계정이 없습니다. 같은 고객사의 활성 계정만 넣을 수 있습니다." : "넣을 수 있는 계정이 없습니다. 같은 회사의 계정만 넣을 수 있습니다."}</p>
            )
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}

// ── 글쓰기 ──────────────────────────────────────────────────────

type Mentionable = { id: string; name: string };

/**
 * 답변·메모 작성(API 명세 13.4). 글 하나에 제출 키 하나를 쓰고, 실패해서 다시 보낼 때도 같은 키를 쓴다.
 * 공개 답변과 내부 메모는 색과 설명으로 구분하고, 작성 중 바꾸면 달라지는 공개 범위를 알려 준다.
 */
export function Composer(props: {
  ticketId: string;
  modes: ("public" | "internal")[];
  limits: UploadLimits | null;
  people?: Mentionable[];
  allowDraft?: boolean;
  /** 담당자 화면: 공개 답변에 답변 템플릿을 골라 넣는다(F-28). */
  templates?: boolean;
  submitText?: string;
  notice?: ReactNode;
  onSent(ticket: BaseDetail | null, text: string): void;
}) {
  const { modes } = props;
  const [visibility, setVisibility] = useState<"public" | "internal">(modes[0]);
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<Mentionable[]>([]);
  const [switched, setSwitched] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const uploads = useUploads(props.limits ?? { maxAttachments: 5, maxFileBytes: 10 * 1024 * 1024, contentTypes: [] });
  const messageKey = useRef("");
  const draftKey = useRef("");
  const mode = modes.includes(visibility) ? visibility : modes[0];
  const internal = mode === "internal";

  function reset() {
    setBody("");
    setMentions([]);
    setSwitched(false);
    uploads.clear();
  }

  async function send() {
    if (!body.trim() || uploads.busy) return;
    setBusy(true);
    setError("");
    messageKey.current ||= newKey();
    try {
      const result = await api<{ ticket: BaseDetail }>("POST", `/tickets/${props.ticketId}/messages`, {
        body: {
          visibility: mode,
          body: body.trim(),
          ...(internal && mentions.length ? { mentions: mentions.map((m) => m.id) } : {}),
          ...(uploads.uploaded.length ? { attachments: uploads.uploaded.map(({ uploadId }) => ({ uploadId })) } : {}),
        },
        idempotencyKey: messageKey.current,
      });
      messageKey.current = "";
      reset();
      props.onSent(result.ticket, internal ? "내부 메모를 남겼습니다." : "답변을 보냈습니다.");
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "IDEMPOTENCY_CONFLICT") {
        // 같은 키로 이미 다른 글이 저장됐다. 새 키로 바꾸고 대화를 다시 읽게 한다.
        messageKey.current = "";
        setError("앞서 보낸 글이 이미 저장됐을 수 있습니다. 대화를 확인한 뒤 다시 보내 주세요.");
        props.onSent(null, "");
      } else setError(failureLine(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft() {
    if (!body.trim()) return;
    setBusy(true);
    setError("");
    draftKey.current ||= newKey();
    try {
      await api("POST", `/tickets/${props.ticketId}/drafts`, { body: { body: body.trim() }, idempotencyKey: draftKey.current });
      draftKey.current = "";
      reset();
      props.onSent(null, "답변 초안으로 저장했습니다. 담당자가 승인하면 요청자에게 보냅니다.");
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "IDEMPOTENCY_CONFLICT") draftKey.current = "";
      setError(failureLine(failure));
    } finally {
      setBusy(false);
    }
  }

  const choices = (props.people ?? []).filter((person) => !mentions.some((m) => m.id === person.id));
  return (
    <div className={`border p-4 ${internal ? "border-(--cds-support-warning) bg-app-note-tint" : "border-app-border bg-app-surface"}`}>
      <Stack gap={4}>
        {props.notice}
        {modes.length > 1 ? (
          <ContentSwitcher
            size="md"
            selectedIndex={modes.indexOf(mode)}
            onChange={({ index }) => {
              const next = modes[index ?? 0];
              if (next !== mode && body.trim()) setSwitched(true);
              setVisibility(next);
            }}
          >
            {modes.map((value) => (
              <Switch key={value} name={value} text={value === "public" ? "고객에게 공개 답변" : "내부 메모"} />
            ))}
          </ContentSwitcher>
        ) : null}
        {modes.length > 1 ? (
          <p className="text-sm text-app-emphasis">
            {internal ? "직원에게만 보입니다. 요청자와 참여자에게는 보이지 않고 알림도 가지 않습니다." : "요청자와 참여자에게 보이고 메일로 알립니다. 첨부도 함께 공개됩니다."}
          </p>
        ) : null}
        {switched ? (
          <InlineNotification
            kind="warning"
            lowContrast
            title={internal ? "내부 메모로 바꿨습니다. 이 글과 첨부는 고객에게 보이지 않습니다." : "공개 답변으로 바꿨습니다. 이 글과 첨부가 요청자에게 보이고 알림이 갑니다."}
            onCloseButtonClick={() => setSwitched(false)}
          />
        ) : null}
        {error ? <InlineNotification kind="error" lowContrast title={error} role="alert" onCloseButtonClick={() => setError("")} /> : null}
        {props.templates && !internal ? (
          <TemplatePicker
            ticketId={props.ticketId}
            onInsert={(text) => setBody((current) => (current.trim() ? `${current.replace(/\s+$/, "")}\n\n${text}` : text))}
          />
        ) : null}
        <TextArea
          id={`composer-${props.ticketId}`}
          labelText={internal ? "내부 메모" : "답변"}
          hideLabel={modes.length > 1}
          placeholder={internal ? "팀에 남길 메모" : "요청자에게 보낼 답변"}
          rows={5}
          maxCount={20000}
          enableCounter
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        {internal && props.people ? (
          <div>
            <ComboBox<Mentionable>
              id={`mention-${props.ticketId}`}
              titleText="멘션"
              helperText="고른 사람에게 알림이 갑니다. 10명까지."
              placeholder="이름으로 찾기"
              items={choices}
              itemToString={(item) => item?.name ?? ""}
              selectedItem={null}
              disabled={mentions.length >= 10}
              onChange={({ selectedItem }) => {
                if (!selectedItem) return;
                setMentions((list) => [...list, selectedItem]);
                setBody((text) => `${text}${text && !text.endsWith(" ") && !text.endsWith("\n") ? " " : ""}@${selectedItem.name} `);
              }}
            />
            <div className="mt-1 flex flex-wrap gap-1">
              {mentions.map((person) => (
                <DismissibleTag key={person.id} type="purple" size="sm" text={`@${person.name}`} dismissTooltipLabel="빼기" onClose={() => setMentions((list) => list.filter((m) => m.id !== person.id))} />
              ))}
            </div>
          </div>
        ) : null}
        {props.limits ? <AttachmentPicker uploads={uploads} limits={props.limits} label={internal ? "첨부 (직원에게만 보임)" : "첨부 (선택)"} /> : null}
        <div className="flex flex-wrap gap-2">
          <Button kind={internal ? "secondary" : "primary"} disabled={busy || uploads.busy || !body.trim()} onClick={() => void send()}>
            {internal ? "메모 남기기" : (props.submitText ?? "답변 보내기")}
          </Button>
          {props.allowDraft && !internal ? (
            <Button kind="tertiary" disabled={busy || !body.trim() || uploads.files.length > 0} onClick={() => void saveDraft()}>
              초안으로 저장
            </Button>
          ) : null}
        </div>
      </Stack>
    </div>
  );
}

type TemplateItem = { id: string; scope: "shared" | "personal"; name: string; body: string };

/**
 * 답변 템플릿 고르기(F-28, SCR-50). 고르면 서버가 그 티켓의 값으로 채운 본문을 작성 칸에 넣는다.
 * 보내지는 않는다. 채우지 못한 항목은 알려 주고 담당자가 직접 고치게 한다.
 */
function TemplatePicker({ ticketId, onInsert }: { ticketId: string; onInsert(text: string): void }) {
  const [items, setItems] = useState<TemplateItem[] | null>(null);
  const [unresolved, setUnresolved] = useState<string[]>([]);
  const [error, setError] = useState("");
  // 고른 뒤 찾기 칸을 비우려고 다시 그린다.
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    api<{ items: TemplateItem[] }>("GET", "/reply-templates", { redirectOnAuth: false }).then(
      (page) => live && setItems(page.items),
      (failure) => live && setError(failureLine(failure)),
    );
    return () => {
      live = false;
    };
  }, []);

  async function pick(item: TemplateItem | null | undefined) {
    if (!item) return;
    setError("");
    try {
      const filled = await api<{ body: string; unresolved: string[] }>("POST", `/tickets/${ticketId}/reply-templates/${item.id}/render`);
      onInsert(filled.body);
      setUnresolved(filled.unresolved);
      setRound((n) => n + 1);
    } catch (failure) {
      setError(failureLine(failure));
    }
  }

  return (
    <div>
      {items?.length === 0 ? (
        <p className="text-sm text-(--cds-text-secondary)">
          저장한 템플릿이 없습니다. <Link href="/ops/reply-templates" className="text-(--cds-link-primary) underline">답변 템플릿</Link>에서 만들 수 있습니다.
        </p>
      ) : items ? (
        <ComboBox<TemplateItem>
          key={round}
          id={`template-${ticketId}`}
          titleText="답변 템플릿"
          helperText="고르면 이 티켓의 값으로 채워 작성 칸에 넣습니다. 쓴 글이 있으면 뒤에 붙습니다."
          placeholder="이름으로 찾기"
          items={items}
          itemToString={(item) => (item ? `${item.scope === "shared" ? "[공용]" : "[개인]"} ${item.name}` : "")}
          selectedItem={null}
          shouldFilterItem={({ item, inputValue }) => !inputValue || item.name.toLowerCase().includes(inputValue.toLowerCase())}
          onChange={({ selectedItem }) => void pick(selectedItem)}
        />
      ) : error ? null : <p role="status" className="text-sm text-(--cds-text-secondary)">답변 템플릿을 불러오는 중입니다.</p>}
      {unresolved.length ? (
        <InlineNotification
          className="mt-2"
          kind="warning"
          lowContrast
          title={`채워지지 않은 항목: ${unresolved.join(", ")}`}
          subtitle="보내기 전에 {{ }} 부분을 직접 고쳐 주세요."
          onCloseButtonClick={() => setUnresolved([])}
        />
      ) : null}
      {error ? <InlineNotification className="mt-2" kind="error" lowContrast title={error} role="alert" onCloseButtonClick={() => setError("")} /> : null}
    </div>
  );
}
