"use client";

import { Button, InlineNotification, Tag } from "@carbon/react";
import Link from "next/link";
import { useState } from "react";
import {
  Composer, Conversation, Facts, Panel, Participants, ReasonModal, RequestBody, TicketLoadError, TicketSkeleton, Timeline, useTicket, type BaseDetail,
} from "@/components/ticket-detail";
import { api, CUSTOMER_STATUS_NAMES, CUSTOMER_STATUS_TAGS, dateTime, TYPE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { KnowledgeLinks } from "@/components/ticket-knowledge";
import { ApprovalSection } from "@/components/ticket-approval";

type PortalDetail = BaseDetail & { closeReasonText: string | null; releasedVersion?: string | null; times: { resolvedAt: string | null; closedAt: string | null } };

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
      {/* 고객사 관리자가 지정 승인자면 여기서 승인·거절한다. 승인자가 아니면 그리지 않는다. */}
      <ApprovalSection ticketId={ticket.id} version={ticket.version} staff={false} onChanged={() => void reload()} />

      {status === "waiting_for_you" ? (
        <InlineNotification className="mt-4" kind="info" lowContrast hideCloseButton title="담당자가 답변을 기다리고 있습니다." subtitle="아래에 답을 남기면 다시 처리가 이어집니다." />
      ) : null}
      {status === "resolved" ? (
        <div className="mt-4 border-l-4 border-[#24a148] bg-[#defbe6] p-4">
          <p className="font-semibold">해결했다고 안내드렸습니다.</p>
          {ticket.releasedVersion ? <p className="mt-1 text-sm">반영 버전 {ticket.releasedVersion}</p> : null}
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
                ...(ticket.times.resolvedAt ? ([["해결", dateTime(ticket.times.resolvedAt)]] as [string, string][]) : []),
                ...(ticket.releasedVersion ? ([["반영 버전", ticket.releasedVersion]] as [string, string][]) : []),
                ...(ticket.times.closedAt ? ([["종료", `${dateTime(ticket.times.closedAt)}${ticket.closeReasonText ? ` · ${ticket.closeReasonText}` : ""}`]] as [string, string][]) : []),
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
