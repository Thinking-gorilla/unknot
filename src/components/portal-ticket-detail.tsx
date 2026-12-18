"use client";

import { Button, InlineNotification, Select, SelectItem, Tag, TextArea } from "@carbon/react";
import Link from "next/link";
import { useState } from "react";
import {
  Composer, Conversation, Facts, Panel, Participants, ReasonModal, RequestBody, TicketLoadError, TicketSkeleton, Timeline, useTicket, type BaseDetail,
} from "@/components/ticket-detail";
import { api, CUSTOMER_STATUS_NAMES, CUSTOMER_STATUS_TAGS, dateTime, duration, minutesText, TYPE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { TICKET_WORK_PHASE_NAMES, type TicketWorkSummary } from "@/lib/ticket-work";
import { KnowledgeLinks } from "@/components/ticket-knowledge";
import { ApprovalSection } from "@/components/ticket-approval";

type PortalDetail = BaseDetail & {
  closeReasonText: string | null;
  releasedVersion?: string | null;
  times: { resolvedAt: string | null; closedAt: string | null };
  workSummary: TicketWorkSummary;
  satisfaction?: { rating: number; comment: string | null } | null;
};

function Satisfaction({ ticket, onSend }: { ticket: PortalDetail; onSend(rating: number, comment: string): Promise<boolean> }) {
  const [rating, setRating] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  if (ticket.satisfaction === undefined) return null;
  return <section className="mt-6 bg-app-surface-muted p-4" aria-labelledby="satisfaction-heading">
    <h2 id="satisfaction-heading" className="mb-2 text-lg font-semibold">요청 처리 만족도</h2>
    {ticket.satisfaction ? <p className="text-sm">평가를 남겼습니다. {ticket.satisfaction.rating} / 5점</p> : <form className="max-w-lg space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      if (!rating || busy) return;
      setBusy(true);
      try { await onSend(Number(rating), comment.trim()); } finally { setBusy(false); }
    }}>
      <Select id="ticket-rating" labelText="만족도 (선택)" size="md" value={rating} onChange={(event) => setRating(event.target.value)}>
        <SelectItem value="" text="점수를 골라 주세요" />
        {[[5, "매우 만족"], [4, "만족"], [3, "보통"], [2, "불만족"], [1, "매우 불만족"]].map(([score, name]) => <SelectItem key={score} value={score} text={`${score}점 · ${name}`} />)}
      </Select>
      <TextArea id="ticket-rating-comment" labelText="한 줄 의견 (선택)" rows={2} maxCount={1000} value={comment} onChange={(event) => setComment(event.target.value)} />
      <Button type="submit" size="md" kind="tertiary" disabled={!rating || busy}>의견 보내기</Button>
    </form>}
  </section>;
}

const ELAPSED_LABELS = { now: "접수 후 경과", resolved: "접수부터 해결까지", closed: "접수부터 종료까지" };

function WorkSummary({ ticket }: { ticket: PortalDetail }) {
  const { totalMinutes, byPhase, elapsedSeconds, through } = ticket.workSummary;
  const resolved = through === "resolved";
  const closed = ticket.customerStatus === "closed";
  const resolution = resolved ? ticket.messages.findLast((message) => message.visibility === "public" && message.purpose === "resolution") : undefined;

  return (
    <section aria-labelledby="work-summary-heading" className="mt-6 bg-app-surface-muted p-4">
      <h2 id="work-summary-heading" className="mb-4 text-lg font-semibold">처리 및 투입 내역</h2>
      <dl className="grid gap-5 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-(--cds-text-secondary)">실제 투입 시간</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{totalMinutes ? minutesText(totalMinutes) : "미기록"}</dd>
        </div>
        <div>
          <dt className="text-sm text-(--cds-text-secondary)">{ELAPSED_LABELS[through]}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{duration(elapsedSeconds)}</dd>
        </div>
      </dl>
      {byPhase.length ? (
        <dl aria-label="단계별 투입 시간" className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-app-border pt-3 text-sm">
          {byPhase.map(({ phase, minutes }) => (
            <div key={phase ?? "unassigned"} className="flex items-baseline gap-2">
              <dt className="text-(--cds-text-secondary)">{phase ? TICKET_WORK_PHASE_NAMES[phase] : "단계 미지정"}</dt>
              <dd className="font-semibold tabular-nums">{minutesText(minutes)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {ticket.releaseUpdate ? (
        <div className="mt-4 border-t border-app-border pt-3">
          <h3 className="mb-1 text-sm font-semibold">운영 반영 안내 · {ticket.releaseUpdate.versionName}</h3>
          <p className="whitespace-pre-wrap break-words text-sm">{ticket.releaseUpdate.summary}</p>
          <p className="mt-2 text-xs text-(--cds-text-secondary)">운영 확인 {dateTime(ticket.releaseUpdate.verifiedAt)} · 공개 {dateTime(ticket.releaseUpdate.publishedAt)}</p>
          {ticket.releaseUpdate.rolledBack ? <Tag type="red">운영 배포 롤백</Tag> : null}
        </div>
      ) : null}
      {resolved || closed ? (
        <div className="mt-4 border-t border-app-border pt-3">
          <h3 className="mb-1 text-sm font-semibold">완료 내역</h3>
          <div className="flex flex-wrap gap-x-6">
            {resolved ? (
              <Facts items={[
                ["해결", dateTime(ticket.times.resolvedAt)],
                ...(ticket.releasedVersion ? [["반영 버전", ticket.releasedVersion] as [string, string]] : []),
              ]} />
            ) : null}
            {closed ? <Facts items={[["종료", dateTime(ticket.times.closedAt)]]} /> : null}
          </div>
          {resolution ? <a className="cds--link mt-2 text-sm" href={`#message-${resolution.id}`}>공개 해결 안내 보기</a> : null}
        </div>
      ) : null}
    </section>
  );
}

/** SCR-06 고객용 티켓 상세. 공개 글만 보이고, 직원 이름은 "지원팀"으로 온다. */
export function PortalTicketDetail({ ticketId }: { ticketId: string }) {
  const { ticket, error, run, reload, toast } = useTicket<PortalDetail>(ticketId);
  const { options } = useTicketOptions();
  const [reopening, setReopening] = useState(false);

  if (error) return <TicketLoadError error={error} backHref="/portal/tickets" />;
  if (!ticket) return <TicketSkeleton />;
  const can = ticket.can;
  const status = ticket.customerStatus;
  const closed = status === "closed";
  // 해결 확인(API 명세 22.3). 수락이면 종료, 아니면 사유와 함께 처리 중으로 돌아간다.
  const feedback = (accepted: boolean, reason?: string, done?: string) =>
    run(() => api<PortalDetail>("POST", `/tickets/${ticket.id}/resolution-feedback`, { body: { expectedVersion: ticket.version, accepted, ...(reason ? { reason } : {}) } }), done);

  return (
    <article>
      <Link className="cds--link text-sm" href="/portal/tickets">
        ← 내 티켓으로
      </Link>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm text-(--cds-text-secondary)">{ticket.number}</span>
        <Tag type={CUSTOMER_STATUS_TAGS[status]}>{CUSTOMER_STATUS_NAMES[status]}</Tag>
      </div>
      <h1 className="mt-1 break-words text-2xl font-semibold">{ticket.title}</h1>
      {can.includes("view_approval") ? (
        <ApprovalSection ticketId={ticket.id} version={ticket.version} staff={false} onChanged={() => void reload()} />
      ) : null}

      {status === "waiting_for_you" ? (
        <InlineNotification className="mt-4" kind="info" lowContrast hideCloseButton title="담당자가 답변을 기다리고 있습니다." subtitle="아래에 답을 남기면 다시 처리가 이어집니다." />
      ) : null}
      {status === "resolved" ? (
        <div className="mt-4 border-l-4 border-(--cds-support-success) bg-app-success-tint p-4">
          <p className="font-semibold">해결했다고 안내드렸습니다.</p>
          <p className="mt-1 text-sm">해결됐으면 확인을 눌러 주세요. 아직 문제가 남아 있으면 무엇이 남았는지 알려 주세요. 담당자가 이어서 처리합니다.</p>
          <p className="mt-1 text-xs text-(--cds-text-secondary)">답이 없으면 정해진 기간이 지난 뒤 자동으로 종료될 수 있습니다.</p>
          {can.includes("confirm") || can.includes("reopen") ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {can.includes("confirm") ? (
                <Button size="md" onClick={() => void feedback(true, undefined, "해결을 확인했습니다. 요청이 종료됐습니다.")}>
                  해결됐어요
                </Button>
              ) : null}
              {can.includes("reopen") ? (
                <Button size="md" kind="tertiary" onClick={() => setReopening(true)}>
                  아직 해결되지 않았어요
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {closed ? (
        <InlineNotification
          className="mt-4"
          kind="info"
          lowContrast
          hideCloseButton
          title={`종료된 요청입니다${ticket.closeReasonText ? ` · ${ticket.closeReasonText}` : ""}.`}
          subtitle={can.includes("reply") ? "답을 남기면 다시 열기 요청으로 담당자에게 전달됩니다." : "추가로 도움이 필요하면 새 요청을 등록해 주세요."}
        />
      ) : null}

      <WorkSummary ticket={ticket} />
      <Satisfaction ticket={ticket} onSend={(rating, comment) => run(() => api<PortalDetail>("POST", `/tickets/${ticket.id}/satisfaction`, { body: { rating, ...(comment ? { comment } : {}) } }), "만족도 의견을 남겼습니다.")} />

      <div className="mt-6 grid gap-8 md:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0">
          <RequestBody ticket={ticket} />
          <section className="mt-8">
            <h2 className="mb-3 text-lg font-semibold">대화</h2>
            <Conversation messages={ticket.messages} staff={false} />
          </section>
          {can.includes("reply") ? (
            <section className="mt-6">
              <Composer
                key={closed ? "closed" : "open"}
                ticketId={ticket.id}
                modes={["public"]}
                limits={options?.limits ?? null}
                submitText={closed ? "다시 열기 요청 보내기" : "답변 보내기"}
                notice={closed ? <p className="text-sm text-(--cds-text-secondary)">이 글은 다시 열기 요청으로 담당자에게 전달됩니다. 담당자가 확인한 뒤 다시 열거나 안내를 드립니다.</p> : null}
                onSent={(next, text) => void run(async () => (next as PortalDetail | null) ?? undefined, closed && text ? "다시 열기 요청을 보냈습니다." : text || undefined)}
              />
            </section>
          ) : closed ? (
            <p className="mt-6 text-sm">
              <Link className="cds--link" href="/portal/tickets/new">
                새 요청 등록
              </Link>
            </p>
          ) : null}
          <section className="mt-10">
            <h2 className="mb-3 text-lg font-semibold">진행 내역</h2>
            <Timeline events={ticket.timeline} staff={false} />
          </section>
        </div>
        <aside className="flex flex-col gap-4">
          <Panel title="요청 정보">
            <Facts
              items={[
                ["유형", ticket.subtype ? `${TYPE_NAMES[ticket.type]} · ${ticket.subtype.name}` : TYPE_NAMES[ticket.type]],
                ["요청자", ticket.requester ? `${ticket.requester.name}${ticket.requester.isMe ? " (나)" : ""}` : "계정 없음"],
                ["고객사", ticket.customer?.name ?? "—"],
                ["접수", dateTime(ticket.createdAt)],
              ]}
            />
          </Panel>
          <Participants ticket={ticket} staff={false} onChange={(act, done) => run(act as () => Promise<PortalDetail>, done)} />
          <KnowledgeLinks ticketId={ticket.id} staff={false} />
        </aside>
      </div>
      {reopening ? (
        <ReasonModal
          open
          heading="아직 해결되지 않았어요"
          label="해결되지 않은 점"
          helper="무엇이 아직 해결되지 않았는지 적어 주세요. 담당자에게 공개 글로 전달되고 요청이 다시 처리 중이 됩니다."
          submitText="담당자에게 보내기"
          onClose={() => setReopening(false)}
          onSubmit={async (text) => {
            const ok = await feedback(false, text, "해결되지 않았다고 전했습니다. 담당자가 이어서 처리합니다.");
            if (ok) setReopening(false);
            return ok;
          }}
        />
      ) : null}
      {toast}
    </article>
  );
}
