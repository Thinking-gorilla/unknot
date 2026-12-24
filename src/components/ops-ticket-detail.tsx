"use client";

import {
  Button, InlineNotification, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  Composer, Conversation, Facts, Panel, Participants, ReasonModal, RequestBody, TicketLoadError, TicketSkeleton, Timeline, useTicket, type BaseDetail,
} from "@/components/ticket-detail";
import { ApprovalSection } from "@/components/ticket-approval";
import { DevelopmentEvents } from "@/components/ticket-dev-events";
import { DispositionModal } from "@/components/ticket-disposition";
import { KnowledgeLinks } from "@/components/ticket-knowledge";
import { OlaPanel } from "@/components/ticket-ola";
import { RelationsSection, useRelations } from "@/components/ticket-relations";
import { SlaPanel } from "@/components/ticket-sla";
import { TriagePanel } from "@/components/ticket-triage";
import { DevelopmentSection } from "@/components/ticket-development";
import { missingOf, missingText, transferMoving, type Development } from "@/components/ticket-development-shared";
import { VerificationSection } from "@/components/ticket-verification";
import {
  api, ApiFailure, CHANNEL_NAMES, dateTime, DISPOSITION_CATEGORY_NAMES, DISPOSITION_NAMES, duration, IMPACT_NAMES, minutesText, newKey, PRIORITY_NAMES, PRIORITY_TAGS, priorityOf, STATUS_NAMES, STATUS_TAGS, TASK_STATUS_NAMES, today,
  TYPE_NAMES, URGENCY_NAMES,
} from "@/lib/api";
import { useTicketOptions, type StaffOptions, type TicketOptionsView } from "@/lib/options";
import { usePolling } from "@/lib/use-visible";
import { useViewer } from "@/components/viewer";
import { TICKET_WORK_PHASE_NAMES, TICKET_WORK_PHASES, type TicketWorkPhase } from "@/lib/ticket-work";
import type { AnalysisDraft } from "@/lib/ticket-analysis";

type Ref = { id: string; name: string } | null;
type Draft = { id: string; body: string; author: { name: string }; viaToken: boolean; createdAt: string };
type TimeEntry = { id: string; workDate: string; minutes: number; phase: TicketWorkPhase | null; note: string; user: { id: string; name: string }; editable: boolean; voidedAt: string | null; createdAt: string };
type OpsDetail = BaseDetail & {
  channel: string;
  requesterContact: string;
  replyEmail: string | null;
  classification: { urgency: string; impact: string; priority: string };
  team: Ref;
  assignee: Ref;
  project: Ref;
  intakeProjectIds?: string[];
  cycle: { id: string; number: number; status: string } | null;
  task: { id: string; title: string; status: string } | null;
  intakeReviewedAt: string | null;
  childTasks: { id: string; title: string; status: string }[];
  estimatedMinutes: number | null;
  satisfaction?: { rating: number; comment: string | null } | null;
  times: {
    firstAssignedAt: string | null;
    startedAt: string | null;
    firstResponseAt: string | null;
    resolvedAt: string | null;
    closedAt: string | null;
    waitingSince: string | null;
    waitingSeconds: number;
    timeSpentMinutes: number;
    firstResponseSeconds: number | null;
    resolutionSeconds: number | null;
  };
  reopenCount: number;
  reopenRequestedAt: string | null;
  drafts: Draft[];
  timeEntries: TimeEntry[];
  development: Development;
  /** 최근 배포 없는 처분(API 명세 22.2). */
  disposition: { id: string; reason: string; category: string; decidedBy: { name: string }; decidedAt: string } | null;
};
// 상태 전이 버튼(코드·상태 정의서 9.3). 글이 필요한 동작은 창에서 받는다.
type ActionSpec = { label: string; kind: "primary" | "secondary" | "tertiary" | "danger--tertiary"; heading: string; field?: string; helper: string; submit: string; done: string };
const ACTIONS: Record<string, ActionSpec> = {
  start: { label: "처리 시작", kind: "primary", heading: "처리 시작", helper: "", submit: "", done: "처리 중으로 바꿨습니다." },
  resume: { label: "처리 재개", kind: "primary", heading: "처리 재개", helper: "", submit: "", done: "처리 중으로 바꿨습니다." },
  wait: {
    label: "답변 요청",
    kind: "tertiary",
    heading: "요청자에게 답변 요청",
    field: "요청자에게 보낼 내용",
    helper: "공개 답변으로 남고 요청자에게 알립니다. 요청자가 답하면 처리 중으로 돌아갑니다.",
    submit: "답변 대기로 바꾸기",
    done: "답변 대기로 바꿨습니다.",
  },
  request_reply: {
    label: "추가 정보 요청", kind: "tertiary", heading: "요청자에게 추가 정보 요청", field: "요청자에게 보낼 내용",
    helper: "티켓 대화에 공개 답변을 남기고 요청자에게 알립니다.", submit: "요청 보내기", done: "추가 정보를 요청했습니다.",
  },
  resolve: { label: "해결", kind: "primary", heading: "해결 안내", field: "해결 안내", helper: "공개 답변으로 남고 요청자에게 해결을 알립니다. 요청자가 확인하면 종료됩니다.", submit: "해결로 바꾸기", done: "해결로 바꿨습니다." },
  close: { label: "종료", kind: "secondary", heading: "티켓 종료", helper: "종료하면 요청자가 확인하지 않아도 끝납니다. 종료 뒤 정해진 기간 안에는 요청자가 재오픈을 요청할 수 있습니다.", submit: "종료", done: "종료했습니다." },
  reopen: { label: "재오픈", kind: "tertiary", heading: "재오픈", field: "재오픈 사유", helper: "내부 메모로 남습니다. 요청자에게는 처리 중으로 보입니다.", submit: "재오픈", done: "다시 처리 중으로 바꿨습니다." },
  dismiss_reopen_request: {
    label: "재오픈 요청 거절",
    kind: "danger--tertiary",
    heading: "재오픈 요청 거절",
    field: "요청자에게 보낼 안내",
    helper: "공개 답변으로 남습니다. 필요하면 새 요청을 접수하도록 안내해 주세요.",
    submit: "거절하고 안내 보내기",
    done: "재오픈 요청을 거절했습니다.",
  },
};
const ACTION_ORDER = ["start", "resume", "wait", "resolve", "close", "reopen", "dismiss_reopen_request"];

/** SCR-12 담당자 티켓 상세. 보이는 버튼은 서버가 준 can 으로 고른다. */
export function OpsTicketDetail({ ticketId, intake = false, onIntakeChanged }: { ticketId: string; intake?: boolean; onIntakeChanged?: () => void }) {
  const { ticket, error, reload, refresh, run, busy, toast } = useTicket<OpsDetail>(ticketId);
  const { options, staff } = useTicketOptions();
  const [action, setAction] = useState<string | null>(null);
  const [disposing, setDisposing] = useState(false);
  const [editor, setEditor] = useState<"task" | "release" | null>(null);
  // 로그인한 사람은 서버 틀이 내려 준다. 화면에서 세션을 다시 읽지 않는다.
  const me = useViewer();
  const [analysisDraft, setAnalysisDraft] = useState<AnalysisDraft | null>(null);
  const { relations, setRelations, reload: reloadRelations } = useRelations(ticketId, ticket?.version ?? 0);
  // 저장소별 이관 가운데 하나라도 만드는 중이면 다시 읽는다.
  const devState = ticket?.development;
  const transferStatus = (devState?.transfers ?? (devState?.transfer ? [devState.transfer] : [])).some((t) => transferMoving(t.status)) ? "queued" : devState?.transfer?.status;
  // 이관이 끝날 때까지 몇 초마다 다시 읽는다. 실패는 조용히 넘기고 다음에 다시 읽는다. 가려진 탭에서는 쉰다.
  usePolling(refresh, transferMoving(transferStatus) ? 4000 : null);

  if (error) return <TicketLoadError error={error} backHref={intake ? "/ops/inbox" : "/ops/tickets"} />;
  if (!ticket) return <TicketSkeleton />;
  const can = ticket.can;
  const spec = action ? ACTIONS[action] : null;
  const owner = can.includes("resolve") || can.includes("close") || can.includes("reopen");
  // 배포 없는 처분은 티켓 담당자(관리자 또는 배정된 담당자)가 접수·처리 중·답변 대기에서 한다(18.2).
  const canDispose =
    ["new", "in_progress", "waiting_for_requester"].includes(ticket.status) && !!me && (me.role === "admin" || (me.role === "agent" && ticket.assignee?.id === me.id));
  const transition = (name: string, message?: string, extra: Record<string, unknown> = {}, onFailure?: (failure: ApiFailure) => void) =>
    run(async () => {
      try {
        return await api<OpsDetail>("POST", `/tickets/${ticket.id}/transitions`, { body: { action: name, expectedVersion: ticket.version, ...(message ? { message } : {}), ...extra } });
      } catch (failure) {
        if (failure instanceof ApiFailure) onFailure?.(failure);
        throw failure;
      }
    }, ACTIONS[name].done);
  // 해결 버튼이 빠진 까닭(코드·상태 정의서 10.3·11.1). 처리 중·답변 대기일 때만 알린다.
  const dev = ticket.development;
  const working = ticket.status === "in_progress" || ticket.status === "waiting_for_requester";
  const resolveBlocked =
    !working || can.includes("resolve")
      ? null
      : dev.resolutionPath === "pending"
        ? "GitHub 이관이 끝나지 않아 아직 해결할 수 없습니다. 아래 개발 항목을 확인하세요."
        : dev.changeSet && !dev.changeSet.ready.deploy
          ? `코드 변경 티켓이라 ${missingText(missingOf(dev.changeSet.ready))}이 있어야 해결할 수 있습니다. 아래 QA·운영 배포 확인에서 기록하세요.`
          : null;

  const reviewable = intake && (working || ticket.status === "new");
  async function saveClassification(body: Record<string, unknown>, done: string, reviewed?: boolean) {
    if (!ticket) return false;
    const ok = await run(() => api<OpsDetail>("PATCH", `/tickets/${ticket.id}${reviewed === undefined ? "" : "/intake-review"}`, {
      body: { ...body, ...(reviewed === undefined ? {} : { reviewed }), expectedVersion: ticket.version },
    }), done);
    if (ok) onIntakeChanged?.();
    return ok;
  }

  return (
    <article>
      <Link className="cds--link text-sm" href={intake ? `/ops/tickets/${ticket.id}` : "/ops/tickets"}>
        {intake ? "티켓 상세 열기" : "← 티켓 목록으로"}
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-(--cds-text-secondary)">{ticket.number}</span>
            <Tag type={STATUS_TAGS[ticket.status]}>{STATUS_NAMES[ticket.status]}</Tag>
            {intake ? <Tag type={ticket.intakeReviewedAt ? "green" : "gray"}>{ticket.intakeReviewedAt ? "분류 완료" : "분류 대기"}</Tag> : null}
            <Tag type={PRIORITY_TAGS[ticket.classification.priority]}>{PRIORITY_NAMES[ticket.classification.priority]}</Tag>
            {ticket.reopenRequestedAt ? <Tag type="red">재오픈 요청</Tag> : null}
            {ticket.drafts.length ? <Tag type="purple">초안 {ticket.drafts.length}건</Tag> : null}
            {relations?.primary ? <Tag type="purple">중복 · 대표 {relations.primary.ticket.number}</Tag> : null}
            {ticket.disposition ? (
              <Tag type={ticket.disposition.category === "resolving" ? "teal" : "warm-gray"} title={`${ticket.disposition.decidedBy.name} · ${dateTime(ticket.disposition.decidedAt)}`}>
                처분 · {DISPOSITION_NAMES[ticket.disposition.reason] ?? ticket.disposition.reason} ({DISPOSITION_CATEGORY_NAMES[ticket.disposition.category] ?? ticket.disposition.category})
              </Tag>
            ) : null}
          </div>
          <h1 className="mt-1 break-words text-2xl font-semibold">{ticket.title}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {ACTION_ORDER.filter((name) => can.includes(name)).map((name) => (
            <Button key={name} kind={ACTIONS[name].kind} size="md" disabled={busy} onClick={() => (name === "start" || name === "resume" ? void transition(name) : setAction(name))}>
              {ACTIONS[name].label}
            </Button>
          ))}
          {intake && can.includes("reply") && !can.includes("wait") ? (
            <Button kind="tertiary" size="md" onClick={() => setAction("request_reply")}>추가 정보 요청</Button>
          ) : null}
          {canDispose ? (
            <Button kind="tertiary" size="md" onClick={() => setDisposing(true)}>
              처분
            </Button>
          ) : null}
        </div>
      </div>
      {!ticket.assignee && (ticket.status === "in_progress" || ticket.status === "waiting_for_requester") ? (
        <p className="mt-2 text-sm text-(--cds-text-secondary)">해결과 종료는 담당자가 정해진 뒤 그 담당자나 관리자가 합니다. 오른쪽에서 먼저 배정하세요.</p>
      ) : ticket.assignee && !owner && !resolveBlocked && (ticket.status === "in_progress" || ticket.status === "waiting_for_requester" || ticket.status === "resolved") ? (
        <p className="mt-2 text-sm text-(--cds-text-secondary)">해결·종료·재오픈은 담당자({ticket.assignee.name})나 관리자가 합니다.</p>
      ) : null}
      {resolveBlocked && ticket.assignee ? <p className="mt-2 text-sm text-(--cds-text-secondary)">{resolveBlocked}</p> : null}
      {ticket.reopenRequestedAt && ticket.status === "closed" ? (
        <InlineNotification
          className="mt-4"
          kind="warning"
          lowContrast
          hideCloseButton
          title={`요청자가 ${dateTime(ticket.reopenRequestedAt)}에 재오픈을 요청했습니다.`}
          subtitle="대화의 재오픈 요청 글을 확인하고 재오픈하거나, 안내와 함께 거절하세요."
        />
      ) : null}

      <ApprovalSection ticketId={ticket.id} version={ticket.version} staff onChanged={() => void reload()} />

      <div className={intake ? "mt-6 grid gap-8" : "mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]"}>
        <div className="min-w-0">
          {intake ? <nav aria-label="접수 검토 항목" className="mb-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <a className="cds--link" href="#intake-classification">분류·배정</a>
            <a className="cds--link" href="#ticket-conversation">대화</a>
            <a className="cds--link" href="#intake-relations">중복 확인</a>
            <a className="cds--link" href="#ticket-triage">AI 분석</a>
          </nav> : null}
          <RequestBody ticket={ticket} />
          {intake ? <details id="intake-classification" className="mt-4 scroll-mt-20 rounded-md border border-app-border">
            <summary className="cursor-pointer p-3 text-sm font-medium">분류, 배정 및 접수 검토</summary>
            <Classification ticket={ticket} options={options} staff={staff} onSave={saveClassification} reviewable={reviewable} />
          </details> : null}

          <section id="ticket-conversation" className="mt-8 scroll-mt-20">
            <h2 className="mb-3 text-lg font-semibold">대화</h2>
            <Conversation messages={ticket.messages} staff />
          </section>

          {ticket.drafts.length ? <Drafts ticket={ticket} run={run} busy={busy} /> : null}

          {can.includes("reply") || can.includes("note") ? (
            <section className="mt-6">
              <Composer
                key={ticket.status === "closed" ? "closed" : "open"}
                ticketId={ticket.id}
                modes={can.includes("reply") ? ["public", "internal"] : ["internal"]}
                limits={options?.limits ?? null}
                people={staff.people}
                allowDraft
                templates
                notice={ticket.status === "closed" ? <p className="text-sm text-(--cds-text-secondary)">종료된 티켓에는 내부 메모만 남길 수 있습니다.</p> : null}
                onSent={(next, text) => { void run(async () => (next as OpsDetail | null) ?? undefined, text || undefined); onIntakeChanged?.(); }}
              />
            </section>
          ) : null}

          <div id="intake-relations" className="scroll-mt-20">
          <RelationsSection
            ticketId={ticket.id}
            number={ticket.number}
            relations={relations}
            setRelations={setRelations}
            onChanged={(text) => {
              void reloadRelations();
              void run(async () => undefined, text);
            }}
          />
          </div>

          <div id="ticket-triage" className="mt-8 scroll-mt-20">
            <TriagePanel
              ticket={ticket}
              teams={staff.teams}
              run={(act, done) => run(act as () => Promise<OpsDetail | void>, done)}
              hasProject={!!ticket.project}
              hasPrimary={!!relations?.primary}
              eligibleRepositories={dev.transferTargets?.map((target) => target.id) ?? []}
              onDraft={setAnalysisDraft}
              onLinked={reloadRelations}
            />
          </div>
          <DevelopmentSection
            ticket={ticket}
            run={run}
            reload={reload}
            primary={relations?.primary ? { id: relations.primary.ticket.id, number: relations.primary.ticket.number } : null}
            analysisDraft={analysisDraft}
            clearAnalysisDraft={() => setAnalysisDraft(null)}
          />
          {dev.resolutionPath === "code_change" ? <VerificationSection ticket={ticket} run={run} /> : null}
          {dev.transfer || dev.history.length ? <DevelopmentEvents ticketId={ticket.id} version={ticket.version} /> : null}

          {ticket.project ? <section className="mt-8" aria-labelledby="child-tasks-heading">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 id="child-tasks-heading" className="text-lg font-semibold">연결된 프로젝트 작업</h2>
              {can.includes("link_project_work") ? <Button size="sm" kind="tertiary" onClick={() => setEditor("task")}>하위 작업 등록</Button> : null}
            </div>
            {ticket.task ? <p className="mb-2 flex flex-wrap items-center gap-3 text-sm">
              <span>대표 작업</span>
              <Link className="cds--link" href={`/ops/projects/${ticket.project.id}?tab=board&task=${ticket.task.id}`}>{ticket.task.title}</Link>
              <span>{TASK_STATUS_NAMES[ticket.task.status]}</span>
            </p> : can.includes("link_project_work") ? <p className="mb-2 text-sm text-(--cds-text-secondary)">기존 작업은 분류·배정의 작업 항목에서 연결할 수 있습니다.</p> : null}
            {ticket.childTasks.length ? <ul className="divide-y divide-app-border">
              {ticket.childTasks.map((task) => <li key={task.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <Link className="cds--link" href={`/ops/projects/${ticket.project!.id}?tab=board&task=${task.id}`}>{task.title}</Link>
                <span>{TASK_STATUS_NAMES[task.status]}</span>
              </li>)}
            </ul> : <p className="text-sm text-(--cds-text-secondary)">연결된 하위 작업이 없습니다.</p>}
          </section> : null}
          {ticket.releaseUpdate || can.includes("publish_release") ? <section className="mt-8" aria-labelledby="release-update-heading">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 id="release-update-heading" className="text-lg font-semibold">요청자용 운영 반영 안내</h2>
              {can.includes("publish_release") ? <Button size="sm" kind="tertiary" onClick={() => setEditor("release")}>
                {can.includes("edit_release") ? "안내 수정·공개" : "안내 작성"}
              </Button> : null}
            </div>
            {ticket.releaseUpdate ? <>
              <p className="text-sm font-medium">{ticket.releaseUpdate.versionName} · 공개 {dateTime(ticket.releaseUpdate.publishedAt)}</p>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm">{ticket.releaseUpdate.summary}</p>
              {ticket.releaseUpdate.rolledBack ? <Tag type="red">운영 배포 롤백</Tag> : null}
            </> : <p className="text-sm text-(--cds-text-secondary)">검증을 통과한 운영 반영 내용을 요청자에게 공개할 수 있습니다.</p>}
          </section> : null}
          <TimeEntries ticket={ticket} run={run} busy={busy} />
          {ticket.satisfaction ? <section className="mt-8">
            <h2 className="mb-2 text-lg font-semibold">요청자 만족도</h2>
            <p className="text-sm">{ticket.satisfaction.rating} / 5점</p>
            {ticket.satisfaction.comment ? <p className="mt-1 whitespace-pre-wrap break-words text-sm">{ticket.satisfaction.comment}</p> : null}
          </section> : null}

          <section className="mt-10">
            <h2 className="mb-3 text-lg font-semibold">진행 내역</h2>
            <Timeline events={ticket.timeline} staff />
          </section>
        </div>

        <aside className="flex flex-col gap-4">
          <SlaPanel ticketId={ticket.id} version={ticket.version} />
          <OlaPanel ticketId={ticket.id} version={ticket.version} />
          {!intake ? <Classification ticket={ticket} options={options} staff={staff} onSave={saveClassification} /> : null}
          <TimesPanel ticket={ticket} />
          <KnowledgeLinks ticketId={ticket.id} staff />
          <Panel title="접수 정보">
            <Facts
              items={[
                ["요청자", ticket.requester ? `${ticket.requester.name}${ticket.requester.isMe ? " (나)" : ""}` : ticket.channel === "monitoring" ? "없음 (모니터링 경보)" : "계정 없음"],
                ["고객사", ticket.customer?.name ?? "—"],
                ["접수 경로", CHANNEL_NAMES[ticket.channel] ?? ticket.channel],
                ["연락 방식", ticket.requesterContact === "email" ? `이메일 (${ticket.replyEmail})` : ticket.requesterContact === "none" ? "회신 불가" : "계정"],
                ["접수", dateTime(ticket.createdAt)],
                ["최근 변경", dateTime(ticket.updatedAt)],
              ]}
            />
          </Panel>
          <Participants ticket={ticket} staff onChange={(act, done) => run(act as () => Promise<OpsDetail>, done)} />
        </aside>
      </div>

      {editor && (editor === "release" || ticket.project) ? <DeliveryEditor kind={editor} ticket={ticket} onClose={() => setEditor(null)} onSave={(value, summary, key) =>
        editor === "release"
          ? run(() => api<OpsDetail>("POST", `/tickets/${ticket.id}/release-update`, { body: { versionName: value, summary, expectedVersion: ticket.version } }), "운영 반영 안내를 공개했습니다.")
          : run(async () => {
            await api("POST", `/projects/${ticket.project!.id}/tasks`, { idempotencyKey: key, body: {
              title: value, parentTicketId: ticket.id, cycleId: ticket.cycle?.status === "open" ? ticket.cycle.id : null,
            } });
          }, "하위 작업을 등록했습니다.")
      } /> : null}
      {action === "resolve" ? (
        <ResolveModal
          ticket={ticket}
          onClose={() => setAction(null)}
          onSubmit={async (message, releasedVersion, onFailure) => {
            const ok = await transition("resolve", message, releasedVersion ? { releasedVersion } : {}, onFailure);
            if (ok) setAction(null);
            else void reload();
            return ok;
          }}
        />
      ) : spec && action ? (
        <ReasonModal
          key={action}
          open
          heading={spec.heading}
          label={spec.field}
          helper={spec.helper}
          submitText={spec.submit}
          danger={action === "dismiss_reopen_request"}
          onClose={() => setAction(null)}
          onSubmit={async (text) => {
            const ok = action === "request_reply"
              ? await run(async () => (await api<{ ticket: OpsDetail }>("POST", `/tickets/${ticket.id}/messages`, { body: { visibility: "public", body: text }, idempotencyKey: newKey() })).ticket, spec.done)
              : await transition(action, spec.field ? text : undefined);
            if (ok) { setAction(null); onIntakeChanged?.(); }
            return ok;
          }}
        />
      ) : null}
      {disposing ? (
        <DispositionModal<OpsDetail>
          ticket={ticket}
          onClose={() => setDisposing(false)}
          onDone={(next, text) => {
            setDisposing(false);
            void run(async () => next, text);
          }}
          onConflict={() => {
            setDisposing(false);
            void run(async () => {
              throw new ApiFailure(409, "VERSION_CONFLICT", "");
            });
          }}
        />
      ) : null}
      {toast}
    </article>
  );
}

// ── 분류·배정·연결 ──────────────────────────────────────────────

type ClassForm = { type: string; subtype: string; urgency: string; impact: string; teamId: string; assigneeId: string; projectId: string; cycleId: string; taskId: string };
type TaskOption = { id: string; title: string; status: string; cycleId: string | null };

function Classification({
  ticket,
  options,
  staff,
  onSave,
  reviewable = false,
}: {
  ticket: OpsDetail;
  options: TicketOptionsView | null;
  staff: StaffOptions;
  onSave(body: Record<string, unknown>, done: string, reviewed?: boolean): Promise<boolean>;
  reviewable?: boolean;
}) {
  const initial: ClassForm = {
    type: ticket.type,
    subtype: ticket.subtype?.code ?? "inquiry",
    urgency: ticket.classification.urgency,
    impact: ticket.classification.impact,
    teamId: ticket.team?.id ?? "",
    assigneeId: ticket.assignee?.id ?? "",
    projectId: ticket.project?.id ?? "",
    cycleId: ticket.cycle?.id ?? "",
    taskId: ticket.task?.id ?? "",
  };
  // 고친 칸만 따로 둔다. 다시 읽어도(충돌 포함) 고친 내용은 남고, 나머지 칸은 최신 값을 보여 준다.
  const [edits, setEdits] = useState<Partial<ClassForm>>({});
  const form: ClassForm = { ...initial, ...edits };
  const [tasks, setTasks] = useState<TaskOption[]>([]);
  const [busy, setBusy] = useState(false);
  const editable = ticket.can.includes("edit");
  const set = (patch: Partial<ClassForm>) => setEdits((current) => ({ ...current, ...patch }));

  useEffect(() => {
    if (!form.projectId) return;
    let live = true;
    api<{ items: TaskOption[] }>("GET", `/projects/${form.projectId}/tasks`).then(
      (page) => live && setTasks(page.items),
      () => live && setTasks([]),
    );
    return () => {
      live = false;
    };
  }, [form.projectId]);

  const team = staff.teams.find((t) => t.id === form.teamId);
  const people = useMemo(() => {
    const list = team ? staff.people.filter((p) => team.memberIds.includes(p.id)) : staff.people;
    // 지금 담당자가 선택지에 없으면(비활성 등) 그대로 보여 준다.
    if (ticket.assignee && form.assigneeId === ticket.assignee.id && !list.some((p) => p.id === ticket.assignee!.id)) return [...list, { ...ticket.assignee, role: "" }];
    return list;
  }, [team, staff.people, ticket.assignee, form.assigneeId]);
  const project = staff.projects.find((p) => p.id === form.projectId);
  const teams = ticket.team && !staff.teams.some((t) => t.id === ticket.team!.id) ? [...staff.teams, { ...ticket.team, memberIds: [] }] : staff.teams;
  const projects = ticket.project && !staff.projects.some((p) => p.id === ticket.project!.id) ? [...staff.projects, { ...ticket.project, cycle: null }] : staff.projects;
  const cycleChoices: { id: string; text: string }[] = [{ id: "", text: "백로그" }];
  if (project?.cycle) cycleChoices.push({ id: project.cycle.id, text: `주기 ${project.cycle.number} (진행 중)` });
  if (ticket.cycle && form.projectId === ticket.project?.id && !cycleChoices.some((c) => c.id === ticket.cycle!.id)) cycleChoices.push({ id: ticket.cycle.id, text: `주기 ${ticket.cycle.number} (완료)` });
  const taskChoices = form.projectId === initial.projectId && ticket.task && !tasks.some((t) => t.id === ticket.task!.id) ? [...tasks, { id: ticket.task.id, title: ticket.task.title, status: "", cycleId: null }] : tasks;

  const changed = (Object.keys(initial) as (keyof ClassForm)[]).filter((key) => form[key] !== initial[key] && !(key === "subtype" && form.type !== "service_request"));
  const nextPriority = priorityOf(form.urgency, form.impact);

  async function save(reviewed?: boolean) {
    const body: Record<string, unknown> = {};
    const id = (value: string) => value || null;
    if (changed.includes("type") || (changed.includes("subtype") && form.type === "service_request")) {
      body.type = form.type;
      if (form.type === "service_request") body.subtype = form.subtype;
    }
    if (changed.includes("urgency") || changed.includes("impact")) Object.assign(body, { urgency: form.urgency, impact: form.impact });
    if (changed.includes("teamId")) body.teamId = id(form.teamId);
    if (changed.includes("assigneeId") || (changed.includes("teamId") && form.assigneeId !== initial.assigneeId)) body.assigneeId = id(form.assigneeId);
    if (changed.includes("projectId")) body.projectId = id(form.projectId);
    if (form.projectId && (changed.includes("projectId") || changed.includes("cycleId"))) body.cycleId = id(form.cycleId);
    if (form.projectId && (changed.includes("projectId") || changed.includes("taskId"))) body.taskId = id(form.taskId);
    setBusy(true);
    const done = reviewed === undefined ? "분류와 배정을 저장했습니다." : reviewed ? "접수 검토를 완료했습니다." : "분류 대기로 되돌렸습니다.";
    if (await onSave(reviewed === false ? {} : body, done, reviewed) && reviewed !== false) setEdits({});
    setBusy(false);
  }

  return (
    <Panel title="분류·배정">
      <Stack gap={4}>
        {!editable ? <p className="text-xs text-(--cds-text-secondary)">종료된 티켓은 분류와 배정을 바꿀 수 없습니다.</p> : null}
        <Select id="cls-type" size="sm" labelText="유형" disabled={!editable} value={form.type} onChange={(e) => set({ type: e.target.value })}>
          {Object.entries(TYPE_NAMES).map(([code, name]) => (
            <SelectItem key={code} value={code} text={name} />
          ))}
        </Select>
        {form.type === "service_request" ? (
          <Select id="cls-subtype" size="sm" labelText="요청 종류" disabled={!editable} value={form.subtype} onChange={(e) => set({ subtype: e.target.value })}>
            {(options?.subtypes.length ? options.subtypes : ticket.subtype ? [ticket.subtype] : []).map((subtype) => (
              <SelectItem key={subtype.code} value={subtype.code} text={subtype.name} />
            ))}
          </Select>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <Select id="cls-urgency" size="sm" labelText="긴급도" disabled={!editable} value={form.urgency} onChange={(e) => set({ urgency: e.target.value })}>
            {Object.entries(URGENCY_NAMES).map(([code, name]) => (
              <SelectItem key={code} value={code} text={name} />
            ))}
          </Select>
          <Select id="cls-impact" size="sm" labelText="영향도" disabled={!editable} value={form.impact} onChange={(e) => set({ impact: e.target.value })}>
            {Object.entries(IMPACT_NAMES).map(([code, name]) => (
              <SelectItem key={code} value={code} text={name} />
            ))}
          </Select>
        </div>
        <div className="text-sm">
          우선순위{" "}
          <Tag size="sm" type={PRIORITY_TAGS[nextPriority]}>
            {PRIORITY_NAMES[nextPriority]}
          </Tag>
          {nextPriority !== ticket.classification.priority ? <span className="text-xs text-(--cds-text-secondary)"> 저장하면 바뀝니다 (지금 {PRIORITY_NAMES[ticket.classification.priority]})</span> : null}
        </div>
        <Select
          id="cls-team"
          size="sm"
          labelText="담당 팀"
          disabled={!editable}
          value={form.teamId}
          onChange={(e) => {
            const next = staff.teams.find((t) => t.id === e.target.value);
            // 다른 팀으로 바꾸면 그 팀 구성원이 아닌 담당자는 비운다(서버도 같은 규칙).
            set({ teamId: e.target.value, ...(next && form.assigneeId && !next.memberIds.includes(form.assigneeId) ? { assigneeId: "" } : {}) });
          }}
        >
          <SelectItem value="" text="팀 없음" />
          {teams.map((t) => (
            <SelectItem key={t.id} value={t.id} text={t.name} />
          ))}
        </Select>
        <Select id="cls-assignee" size="sm" labelText="담당자" helperText={team ? `${team.name} 구성원만 고를 수 있습니다.` : undefined} disabled={!editable} value={form.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })}>
          <SelectItem value="" text="미배정" />
          {people.map((person) => (
            <SelectItem key={person.id} value={person.id} text={person.name} />
          ))}
        </Select>
        <Select
          id="cls-project"
          size="sm"
          labelText="프로젝트"
          disabled={!editable}
          value={form.projectId}
          onChange={(e) => {
            const next = staff.projects.find((p) => p.id === e.target.value);
            setTasks([]);
            // 프로젝트를 바꾸면 주기·작업을 다시 고른다. 기본은 진행 중 주기.
            set({ projectId: e.target.value, cycleId: next?.cycle?.id ?? "", taskId: "" });
          }}
        >
          <SelectItem value="" text="프로젝트 없음" />
          {projects.map((p) => (
            <SelectItem key={p.id} value={p.id} text={ticket.intakeProjectIds?.includes(p.id) ? `${p.name} (고객사 매칭)` : p.name} />
          ))}
        </Select>
        {form.projectId ? (
          <>
            <Select id="cls-cycle" size="sm" labelText="주기" disabled={!editable} value={form.cycleId} onChange={(e) => set({ cycleId: e.target.value })}>
              {cycleChoices.map((c) => (
                <SelectItem key={c.id} value={c.id} text={c.text} />
              ))}
            </Select>
            <Select id="cls-task" size="sm" labelText="작업" disabled={!editable} value={form.taskId} onChange={(e) => set({ taskId: e.target.value })}>
              <SelectItem value="" text="작업 없음" />
              {taskChoices.map((t) => (
                <SelectItem key={t.id} value={t.id} text={t.status ? `${t.title} · ${TASK_STATUS_NAMES[t.status]}` : t.title} />
              ))}
            </Select>
            <Link className="cds--link text-xs" href={`/ops/projects/${form.projectId}`}>
              프로젝트 열기
            </Link>
          </>
        ) : null}
        {editable ? (
          <div className="flex flex-wrap gap-2">
            {reviewable ? <Button size="sm" kind="tertiary" disabled={busy} onClick={() => void save(!ticket.intakeReviewedAt)}>
              {ticket.intakeReviewedAt ? "분류 대기로 되돌리기" : "저장하고 분류 완료"}
            </Button> : null}
            <Button size="sm" disabled={busy || changed.length === 0} onClick={() => void save()}>
              저장
            </Button>
            {changed.length ? (
              <Button size="sm" kind="ghost" onClick={() => setEdits({})}>
                되돌리기
              </Button>
            ) : null}
          </div>
        ) : null}
      </Stack>
    </Panel>
  );
}

function DeliveryEditor({ kind, ticket, onClose, onSave }: {
  kind: "release" | "task"; ticket: OpsDetail; onClose(): void;
  onSave(value: string, summary: string, key: string): Promise<boolean>;
}) {
  const release = kind === "release";
  const previous = release && ticket.can.includes("edit_release") ? ticket.releaseUpdate : null;
  const [value, setValue] = useState(previous?.versionName ?? "");
  const [summary, setSummary] = useState(previous?.summary ?? "");
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newKey);
  return <Modal open modalHeading={release ? "요청자용 운영 반영 안내" : "하위 작업 등록"}
    primaryButtonText={release ? "요청자에게 공개" : "작업 등록"} secondaryButtonText="취소"
    primaryButtonDisabled={busy || !value.trim() || (release && !summary.trim())}
    onRequestClose={() => { if (!busy) onClose(); }}
    onRequestSubmit={async () => {
      if (busy) return;
      setBusy(true);
      if (await onSave(value.trim(), summary.trim(), key)) onClose();
      else setBusy(false);
    }}>
    <Stack gap={5}>
      {release ? <p className="text-sm">포털과 월간 리포트에 표시됩니다. 요청자에게 전달할 내용만 입력하세요.</p> : null}
      <TextInput id="delivery-title" labelText={release ? "공개 버전" : "작업 제목"} maxLength={release ? 100 : 200}
        value={value} onChange={(event) => { setValue(event.target.value); setKey(newKey()); }} />
      {release ? <TextArea id="delivery-summary" labelText="공개 내용" rows={5} maxLength={2000} value={summary}
        onChange={(event) => setSummary(event.target.value)} /> : null}
    </Stack>
  </Modal>;
}

// ── 시간 ────────────────────────────────────────────────────────

function TimesPanel({ ticket }: { ticket: OpsDetail }) {
  const { times } = ticket;
  // 대기 중이면 지금까지의 구간을 더해 보여 준다. 렌더할 때의 시각이면 충분하다.
  const [now] = useState(() => Date.now());
  const waitingNow = times.waitingSince ? Math.max(0, Math.round((now - new Date(times.waitingSince).getTime()) / 1000)) : 0;
  return (
    <Panel title="시간">
      <Facts
        items={[
          ["첫 응답까지", times.firstResponseAt ? duration(times.firstResponseSeconds) : "아직 없음"],
          ["해결까지", times.resolvedAt ? duration(times.resolutionSeconds) : "—"],
          ["답변 대기 합계", times.waitingSeconds + waitingNow === 0 && !times.waitingSince ? "없음" : `${duration(times.waitingSeconds + waitingNow)}${times.waitingSince ? " (대기 중)" : ""}`],
          ["투입시간 합계", minutesText(times.timeSpentMinutes)],
          ["재오픈", `${ticket.reopenCount}회`],
        ]}
      />
    </Panel>
  );
}

type Run = (action: () => Promise<OpsDetail | void>, done?: string) => Promise<boolean>;

function TimeEntries({ ticket, run, busy }: { ticket: OpsDetail; run: Run; busy: boolean }) {
  const [entry, setEntry] = useState({ workDate: today(), minutes: "", note: "", phase: "" });
  const canLog = ticket.can.includes("log_time");
  const minutes = Number(entry.minutes);
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 && entry.note.trim().length > 0 && !!entry.workDate;
  return (
    <section className="mt-10">
      <h2 className="mb-1 text-lg font-semibold">투입시간</h2>
      <TimeEstimate key={ticket.estimatedMinutes ?? "unset"} ticket={ticket} run={run} busy={busy} />
      <p className="mb-3 text-sm text-(--cds-text-secondary)">취소한 기록은 합계에서 빠집니다.</p>
      {canLog ? (
        <form
          className="mb-4 flex flex-wrap items-end gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!valid) return;
            const ok = await run(async () => {
              await api("POST", `/tickets/${ticket.id}/time-entries`, { body: { workDate: entry.workDate, minutes, note: entry.note.trim(), phase: entry.phase || null } });
            }, `${minutesText(minutes)}을 기록했습니다.`);
            if (ok) setEntry({ workDate: entry.workDate, minutes: "", note: "", phase: "" });
          }}
        >
          <div className="w-40">
            <TextInput id="time-date" type="date" size="md" labelText="작업일" max={today()} value={entry.workDate} onChange={(e) => setEntry({ ...entry, workDate: e.target.value })} />
          </div>
          <div className="w-28">
            <TextInput id="time-minutes" size="md" labelText="분" inputMode="numeric" placeholder="30" value={entry.minutes} onChange={(e) => setEntry({ ...entry, minutes: e.target.value.replace(/\D/g, "") })} />
          </div>
          <Select id="time-phase" size="md" labelText="작업 단계 (선택)" value={entry.phase} onChange={(e) => setEntry({ ...entry, phase: e.target.value })}>
            <SelectItem value="" text="단계 미지정" />
            {TICKET_WORK_PHASES.map((phase) => <SelectItem key={phase} value={phase} text={TICKET_WORK_PHASE_NAMES[phase]} />)}
          </Select>
          <div className="min-w-48 flex-1">
            <TextInput id="time-note" size="md" labelText="작업 내용" maxLength={500} value={entry.note} onChange={(e) => setEntry({ ...entry, note: e.target.value })} />
          </div>
          <Button type="submit" size="md" kind="tertiary" disabled={!valid || busy}>
            기록
          </Button>
        </form>
      ) : null}
      {ticket.timeEntries.length ? (
        <Table size="sm" aria-label="투입시간">
          <TableHead>
            <TableRow>
              <TableHeader>작업일</TableHeader>
              <TableHeader>작업자</TableHeader>
              <TableHeader>시간</TableHeader>
              <TableHeader>작업 단계</TableHeader>
              <TableHeader>내용</TableHeader>
              <TableHeader />
            </TableRow>
          </TableHead>
          <TableBody>
            {ticket.timeEntries.map((row) => (
              <TableRow key={row.id} className={row.voidedAt ? "text-(--cds-text-helper)" : undefined}>
                <TableCell className="whitespace-nowrap">{row.workDate}</TableCell>
                <TableCell>{row.user.name}</TableCell>
                <TableCell className={`whitespace-nowrap ${row.voidedAt ? "line-through" : ""}`}>{minutesText(row.minutes)}</TableCell>
                <TableCell className="whitespace-nowrap">{row.phase ? TICKET_WORK_PHASE_NAMES[row.phase] : "미지정"}</TableCell>
                <TableCell className="break-words">
                  {row.note}
                  {row.voidedAt ? (
                    <Tag size="sm" type="gray" className="ml-2">
                      취소됨
                    </Tag>
                  ) : null}
                </TableCell>
                <TableCell>
                  {row.editable ? (
                    <Button kind="ghost" size="sm" onClick={() => void run(async () => void (await api("POST", `/time-entries/${row.id}/void`)), "기록을 취소했습니다.")}>
                      취소
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">기록이 없습니다.</p>
      )}
    </section>
  );
}

function TimeEstimate({ ticket, run, busy }: { ticket: OpsDetail; run: Run; busy: boolean }) {
  const [value, setValue] = useState(ticket.estimatedMinutes?.toString() ?? "");
  const estimate = value === "" ? null : Number(value);
  const diff = ticket.estimatedMinutes === null ? null : ticket.times.timeSpentMinutes - ticket.estimatedMinutes;
  return <div className="mb-4">
    <dl className="flex flex-wrap gap-5 text-sm">
      <div><dt>예상 투입</dt><dd className="font-semibold">{ticket.estimatedMinutes ? minutesText(ticket.estimatedMinutes) : "미입력"}</dd></div>
      <div><dt>실제 투입</dt><dd className="font-semibold">{minutesText(ticket.times.timeSpentMinutes)}</dd></div>
      {diff !== null ? <div><dt>예상 대비</dt><dd className="font-semibold">{diff > 0 ? minutesText(diff) + " 초과" : diff < 0 ? minutesText(-diff) + " 이내" : "일치"}</dd></div> : null}
    </dl>
    {ticket.can.includes("edit") ? <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (estimate !== ticket.estimatedMinutes && (estimate === null || estimate > 0 && estimate <= 1_000_000)) {
        void run(() => api<OpsDetail>("PATCH", `/tickets/${ticket.id}`, { body: { expectedVersion: ticket.version, estimatedMinutes: estimate } }), "예상 투입시간을 저장했습니다.");
      }
    }}>
      <TextInput id="time-estimate" labelText="예상 투입 (분)" size="md" inputMode="numeric" maxLength={7} value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} />
      <Button type="submit" size="md" kind="tertiary" disabled={busy || estimate === ticket.estimatedMinutes || estimate !== null && (estimate < 1 || estimate > 1_000_000)}>예상 시간 저장</Button>
    </form> : null}
  </div>;
}

// ── 답변 초안 ───────────────────────────────────────────────────

function Drafts({ ticket, run, busy }: { ticket: OpsDetail; run: Run; busy: boolean }) {
  const [review, setReview] = useState<{ draft: Draft; body: string } | null>(null);
  const canSend = ticket.can.includes("reply");
  return (
    <section className="mt-6 border border-app-pending-border p-4">
      <h2 className="mb-1 text-base font-semibold">승인 대기 답변 초안 {ticket.drafts.length}건</h2>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">승인하면 공개 답변으로 요청자에게 보냅니다. 보내기 전에 고칠 수 있습니다.</p>
      <ul className="space-y-3">
        {ticket.drafts.map((draft) => (
          <li key={draft.id} className="bg-app-pending-tint p-3">
            <div className="mb-1 flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">{draft.author.name}</span>
              {draft.viaToken ? (
                <Tag size="sm" type="purple">
                  API·MCP
                </Tag>
              ) : null}
              <span className="text-(--cds-text-secondary)">{dateTime(draft.createdAt)}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{draft.body}</p>
            <div className="mt-2 flex gap-2">
              {canSend ? (
                <Button size="sm" onClick={() => setReview({ draft, body: draft.body })}>
                  검토 후 보내기
                </Button>
              ) : null}
              <Button size="sm" kind="ghost" disabled={busy} onClick={() => void run(() => api<OpsDetail>("POST", `/drafts/${draft.id}/discard`), "초안을 버렸습니다.")}>
                버리기
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Modal
        open={!!review}
        size="md"
        modalHeading="초안 검토 후 보내기"
        primaryButtonText="공개 답변으로 보내기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!review?.body.trim() || busy}
        onRequestClose={() => setReview(null)}
        onRequestSubmit={async () => {
          if (!review) return;
          const edited = review.body.trim() !== review.draft.body;
          const ok = await run(() => api<OpsDetail>("POST", `/drafts/${review.draft.id}/approve`, { body: edited ? { body: review.body.trim() } : {} }), "초안을 승인해 보냈습니다.");
          if (ok) setReview(null);
        }}
      >
        {review ? (
          <Stack gap={4}>
            <p className="text-sm">요청자와 참여자에게 보이고 메일로 알립니다.</p>
            <TextArea id="draft-body" labelText="답변" rows={8} maxCount={20000} enableCounter value={review.body} onChange={(e) => setReview({ ...review, body: e.target.value })} />
          </Stack>
        ) : null}
      </Modal>
    </section>
  );
}

// ── 해결 ────────────────────────────────────────────────────────

/** 해결 안내와 고객용 반영 버전(API 명세 15.4). 해결 조건이 모자라 거절되면 빠진 것을 보여 준다. */
function ResolveModal({
  ticket,
  onClose,
  onSubmit,
}: {
  ticket: OpsDetail;
  onClose(): void;
  onSubmit(message: string, releasedVersion: string, onFailure: (failure: ApiFailure) => void): Promise<boolean>;
}) {
  const spec = ACTIONS.resolve;
  const [message, setMessage] = useState("");
  const [version, setVersion] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [missingRepos, setMissingRepos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const code = ticket.development.resolutionPath === "code_change";
  return (
    <Modal
      open
      modalHeading={spec.heading}
      primaryButtonText={spec.submit}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !message.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setMissing([]);
        await onSubmit(message.trim(), version.trim(), (failure) => {
          if (failure.code === "VERIFICATION_REQUIRED") {
            setMissing(failure.missing.length ? failure.missing : ["qa", "deploy"]);
            setMissingRepos(failure.repositories);
          }
        });
        setBusy(false);
      }}
    >
      <Stack gap={5}>
        {missing.length ? (
          <InlineNotification
            kind="error"
            lowContrast
            hideCloseButton
            role="alert"
            title="해결 조건을 채우지 못했습니다."
            subtitle={`빠진 것: ${missingText(missing)}${missing.includes("deploy") && missingRepos.length ? ` (운영 반영 확인이 필요한 저장소: ${missingRepos.join(", ")})` : ""}. QA·운영 배포 확인에서 기록한 뒤 다시 해결하세요.`}
          />
        ) : null}
        <TextArea id="resolve-message" labelText={spec.field} helperText={spec.helper} rows={5} maxCount={20000} enableCounter value={message} onChange={(e) => setMessage(e.target.value)} />
        <TextInput
          id="resolve-version"
          labelText="반영 버전 (선택)"
          helperText={code ? "요청자에게 보이는 반영 버전입니다. 운영 반영 확인의 버전을 적으면 됩니다." : "요청자 화면과 해결 안내 메일에 보입니다."}
          maxLength={100}
          placeholder="v1.4.2"
          value={version}
          onChange={(e) => setVersion(e.target.value)}
        />
      </Stack>
    </Modal>
  );
}
