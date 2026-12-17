"use client";

import { Button, Tag, TextArea } from "@carbon/react";
import { useEffect, useState } from "react";
import { ResultToast, type ResultNotice } from "@/components/result-toast";
import { ReasonModal } from "@/components/ticket-detail";
import { api, ApiFailure, APPROVAL_STATE_NAMES, APPROVAL_STATE_TAGS, dateTime, failureText } from "@/lib/api";

type Request = {
  id: string;
  status: string;
  summary: string;
  approver: { name: string };
  requestedBy: { name: string } | null;
  requestedAt: string;
  dueAt: string;
  decidedBy: { name: string } | null;
  decidedAt: string | null;
  reason: string | null;
};
type Approval = {
  required: boolean;
  state: string;
  ticket: { id: string; number: string; title: string; subtype: { code: string; name: string } | null };
  requests: Request[];
  canDecide: boolean;
  canRequest: boolean;
};
type Decision = { action: "approve" | "reject"; requestId: string };

/**
 * SCR-14 서비스 요청 사전 승인(API 명세 22.5, 코드·상태 정의서 18.5).
 * 직원과 그 티켓의 승인자만 읽을 수 있다. 읽을 수 없거나 승인이 필요 없는 티켓이면 아무것도 그리지 않는다.
 * 판단·재요청 뒤에는 onChanged로 티켓을 다시 읽게 한다(처리 시작·이관 버튼이 바뀐다).
 */
export function ApprovalSection({ ticketId, version, staff, onChanged }: { ticketId: string; version: number; staff: boolean; onChanged(): void }) {
  const [approval, setApproval] = useState<Approval | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [summary, setSummary] = useState("");
  const [note, setNote] = useState<ResultNotice | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<Approval>("GET", `/tickets/${ticketId}/approval`).then(
      (data) => live && setApproval(data),
      () => live && setApproval(null),
    );
    return () => {
      live = false;
    };
  }, [ticketId, version]);

  if (!approval || (!approval.required && approval.requests.length === 0)) return null;
  const latest = approval.requests[0];

  function confirmDecision(action: Decision["action"]) {
    if (!latest) return;
    setNote(null);
    setDecision({ action, requestId: latest.id });
  }

  const decide = async ({ action, requestId }: Decision, reason: string) => {
    if (busy) return false;
    if (!approval.canDecide || latest?.id !== requestId) {
      setNote({ kind: "error", text: "승인 요청이 변경됐습니다. 창을 닫고 현재 상태를 확인해 주세요." });
      return false;
    }
    setBusy(true);
    setNote(null);
    try {
      setApproval(await api<Approval>("POST", `/tickets/${ticketId}/approval-decisions`, { body: { requestId, decision: action, ...(reason ? { reason } : {}) } }));
      setDecision(null);
      setNote({ kind: "success", text: action === "approve" ? "승인했습니다. 담당자가 처리를 시작할 수 있습니다." : "거절했습니다. 담당자에게 사유와 함께 알렸습니다." });
      onChanged();
      return true;
    } catch (failure) {
      setNote({ kind: "error", text: failure instanceof ApiFailure && failure.status === 403 ? "이 요청을 판단할 권한이 없습니다." : failureText(failure) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const request = async () => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      setApproval(await api<Approval>("POST", `/tickets/${ticketId}/approval-requests`, { body: { summary: summary.trim() } }));
      setSummary("");
      setNote({ kind: "success", text: "보완한 내용으로 다시 승인을 요청했습니다." });
      onChanged();
    } catch (failure) {
      setNote({
        kind: "error",
        text: failure instanceof ApiFailure && failure.fieldCode("approval") === "NOT_ALLOWED" ? "대기 중이거나 이미 승인된 요청이 있어 새로 요청할 수 없습니다." : failureText(failure),
      });
    } finally {
      setBusy(false);
    }
  };

  const blocked = approval.state === "pending" || approval.state === "rejected";
  return (
    <section
      className={`mt-4 border-l-4 p-4 ${approval.state === "rejected" ? "border-(--cds-support-error) bg-app-danger-tint" : approval.state === "pending" ? "border-app-pending-border bg-app-pending-tint" : "border-(--cds-support-success) bg-app-success-tint"}`}
      aria-labelledby="approval-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="approval-heading" className="text-base font-semibold">
            사전 승인
          </h2>
          <Tag type={APPROVAL_STATE_TAGS[approval.state] ?? "gray"}>{APPROVAL_STATE_NAMES[approval.state] ?? approval.state}</Tag>
          {approval.ticket.subtype ? <span className="text-sm text-(--cds-text-secondary)">{approval.ticket.subtype.name}</span> : null}
        </div>
        {approval.canDecide ? (
          <div className="flex gap-2">
            <Button size="md" disabled={busy} onClick={() => confirmDecision("approve")}>
              승인
            </Button>
            <Button size="md" kind="danger--tertiary" disabled={busy} onClick={() => confirmDecision("reject")}>
              거절
            </Button>
          </div>
        ) : null}
      </div>
      {staff && blocked ? (
        <p className="mt-2 text-sm">
          {approval.state === "pending" ? "승인 전에는 처리 시작, GitHub 이관, 해결형 처분을 할 수 없습니다." : "승인이 거절됐습니다. 보완해 다시 요청하거나, 처분 ‘승인 거절’로 종료하세요."}
        </p>
      ) : null}
      {latest ? (
        <div className="mt-3 text-sm">
          <p className="whitespace-pre-wrap break-words">{latest.summary}</p>
          <p className="mt-1 text-xs text-(--cds-text-secondary)">
            승인자 {latest.approver.name} · {latest.requestedBy ? `${latest.requestedBy.name} 요청` : "접수할 때 자동 요청"} · {dateTime(latest.requestedAt)}
            {latest.status === "pending" ? ` · 판단 기한 ${dateTime(latest.dueAt)}` : ""}
          </p>
          {latest.decidedAt ? (
            <p className="mt-1 text-xs text-(--cds-text-secondary)">
              {latest.status === "approved" ? "승인" : "거절"} · {latest.decidedBy?.name ?? ""} · {dateTime(latest.decidedAt)}
              {latest.reason ? ` · 사유: ${latest.reason}` : ""}
            </p>
          ) : null}
        </div>
      ) : null}
      {approval.canRequest ? (
        <form
          className="mt-4 border-t border-app-border pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (summary.trim()) void request();
          }}
        >
          <TextArea id="approval-summary" labelText="보완해 다시 요청" helperText="거절 사유를 반영한 내용을 적어 주세요. 승인자에게 다시 알립니다." rows={3} maxCount={5000} value={summary} onChange={(e) => setSummary(e.target.value)} />
          <Button className="mt-2" type="submit" size="md" kind="tertiary" disabled={busy || !summary.trim()}>
            다시 승인 요청
          </Button>
        </form>
      ) : null}
      {approval.requests.length > 1 ? (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-(--cds-link-primary)">이전 요청 {approval.requests.length - 1}건</summary>
          <ul className="mt-2">
            {approval.requests.slice(1).map((r) => (
              <li key={r.id} className="border-b border-(--cds-border-subtle-00) py-1.5">
                <Tag size="sm" type={APPROVAL_STATE_TAGS[r.status] ?? "gray"}>
                  {APPROVAL_STATE_NAMES[r.status] ?? r.status}
                </Tag>{" "}
                <span className="break-words">{r.summary}</span>
                <span className="block text-xs text-(--cds-text-secondary)">
                  {dateTime(r.requestedAt)}
                  {r.decidedBy ? ` · ${r.decidedBy.name} ${dateTime(r.decidedAt)}` : ""}
                  {r.reason ? ` · 사유: ${r.reason}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {decision ? (
        <ReasonModal
          open
          danger={decision.action === "reject"}
          heading={decision.action === "approve" ? "이 요청을 승인할까요?" : "승인 거절"}
          label={decision.action === "reject" ? "거절 사유" : undefined}
          helper={decision.action === "approve"
            ? "승인하면 담당자가 이 요청의 처리를 시작할 수 있습니다."
            : "담당자에게 전달됩니다. 무엇을 보완하면 되는지 적어 주세요."}
          submitText={decision.action === "approve" ? "승인" : "거절"}
          feedback={<ResultToast notice={note} onDismiss={() => setNote(null)} className="mt-3" />}
          onClose={() => {
            if (!busy) setDecision(null);
          }}
          onSubmit={(text) => decide(decision, text)}
        />
      ) : <ResultToast notice={note} onDismiss={() => setNote(null)} />}
    </section>
  );
}
