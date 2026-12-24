"use client";

import { Button, InlineNotification, Select, SelectItem, Stack, Tag, TextArea, TextInput } from "@carbon/react";
import { type TransferView, type TransferTarget, type DevTicket, type Run, ExternalLink, FormModal, FactGrid } from "@/components/ticket-development-shared";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useRef, useState } from "react";
import { failureLine } from "@/lib/failure";
import { api, ApiFailure, dateTime, isConflict, ISSUE_REASON_NAMES, ISSUE_STATE_NAMES, LINK_KIND_NAMES, newKey, PR_STATE_NAMES, PR_STATE_TAGS, TRANSFER_ERROR_NAMES, TRANSFER_STATUS_NAMES, TRANSFER_STATUS_TAGS } from "@/lib/api";
import type { AnalysisDraft } from "@/lib/ticket-analysis";

// ── 개발(GitHub 이관) ───────────────────────────────────────────

type Recovery = "manual_link" | "confirm_not_created" | "unlink";
const RECOVERY_ORDER = ["retry", "reconcile", "manual_link", "confirm_not_created", "unlink"];
const RECOVERY_LABELS: Record<string, string> = {
  retry: "다시 시도",
  reconcile: "기존 이슈 대조",
  manual_link: "이슈 수동 연결",
  confirm_not_created: "미생성 확정",
  unlink: "연결 해제",
};
const RECOVERY_PATHS: Record<string, string> = {
  retry: "retry",
  reconcile: "reconcile",
  manual_link: "manual-link",
  confirm_not_created: "confirm-not-created",
  unlink: "unlink",
};

/** 상태마다 담당자가 알아야 할 한 줄(코드·상태 정의서 10.1). */
function statusHelp(transfer: TransferView) {
  switch (transfer.status) {
    case "queued":
      return transfer.attempts ? `일시 오류로 다시 시도를 기다립니다(${transfer.attempts}회 시도).` : "GitHub에 이슈를 만들려고 기다리는 중입니다.";
    case "in_progress":
      return "GitHub에 이슈를 만드는 중입니다.";
    case "not_created":
      return "GitHub에 이슈가 만들어지지 않았습니다. 원인을 고친 뒤 다시 시도하세요. 같은 식별표로 먼저 대조하므로 이슈가 두 번 생기지 않습니다.";
    case "needs_review":
      return "이슈가 만들어졌는지 확실하지 않습니다. 기존 이슈를 대조해 보고, 그래도 정리되지 않으면 관리자가 수동 연결하거나 미생성을 확정합니다.";
    case "unlinked":
      return "이슈와의 연결을 해제했습니다. 필요하면 새로 이관할 수 있습니다.";
    default:
      return "";
  }
}

function reconcileText(transfer: TransferView) {
  if (!transfer.reconciledAt || transfer.status !== "needs_review") return null;
  const n = transfer.reconcileCandidates ?? 0;
  const result =
    n === 0
      ? "같은 식별표의 이슈가 없습니다. 마지막 시도 10분 뒤 관리자가 미생성을 확정할 수 있습니다."
      : `후보가 ${n}건이라 자동으로 연결하지 않았습니다. 관리자가 맞는 이슈를 수동 연결하세요.`;
  return `마지막 대조 ${dateTime(transfer.reconciledAt)} · ${result}`;
}

/** SCR-12의 "개발" 항목. GitHub 이관과 이슈·PR 진행, 복구 명령(API 명세 14.4·14.5). */
/** primary: 이 티켓이 중복이면 대표 티켓(코드·상태 정의서 18.1). 새 이관은 대표에서 한다. */
export function DevelopmentSection({ ticket, run, reload, primary, analysisDraft, clearAnalysisDraft }: {
  ticket: DevTicket;
  run: Run;
  reload(): Promise<unknown>;
  primary?: { id: string; number: string } | null;
  analysisDraft?: AnalysisDraft | null;
  clearAnalysisDraft?(): void;
}) {
  const dev = ticket.development;
  const transfers = dev.transfers ?? (dev.transfer && dev.transfer.status !== "not_created" && dev.transfer.status !== "unlinked" ? [{ ...dev.transfer, label: null }] : []);
  const targets = dev.transferTargets ?? [];
  const [transferring, setTransferring] = useState(false);
  const canTransfer = ticket.can.includes("transfer");
  const pendingReview = transfers.some((t) => t.status === "needs_review");
  const closeTransfer = () => {
    setTransferring(false);
    clearAnalysisDraft?.();
  };

  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">개발</h2>
        {canTransfer ? (
          <Button size="md" kind="tertiary" onClick={() => setTransferring(true)}>
            {transfers.length ? "다른 저장소로 이관" : "GitHub 이슈로 이관"}
          </Button>
        ) : null}
      </div>

      {primary && !transfers.length ? (
        <div className="mb-3 border-l-4 border-(--cds-link-primary) bg-app-info-tint p-3 text-sm" role="status">
          <p className="font-semibold">중복 티켓입니다. 대표 티켓({primary.number})에서 이관하세요.</p>
          <Link className="cds--link mt-1 inline-block" href={`/ops/tickets/${primary.id}`}>
            대표 티켓 {primary.number} 열기
          </Link>
        </div>
      ) : null}
      {dev.resolutionPath === "pending" ? (
        <InlineNotification
          className="mb-3"
          kind="warning"
          lowContrast
          hideCloseButton
          title="GitHub 이관이 끝나지 않아 아직 해결할 수 없습니다."
          subtitle={
            pendingReview
              ? "확인 필요 상태를 정리하면(대조, 수동 연결, 미생성 확정) 해결할 수 있습니다."
              : "이관이 끝나면 해결할 수 있습니다. 이 화면은 몇 초마다 새로 읽습니다."
          }
        />
      ) : null}
      {dev.resolutionPath === "code_change" ? (
        <p className="mb-3 text-sm text-(--cds-text-secondary)">
          코드 변경 티켓입니다. 해결하려면 아래 QA와{transfers.length > 1 ? " 이관한 저장소마다의" : ""} 운영 배포 확인을 채워야 합니다.
        </p>
      ) : null}

      {transfers.length ? (
        <div className="flex flex-col gap-3">
          {transfers.map((transfer) => (
            <TransferCard key={transfer.id} ticketId={ticket.id} transfer={transfer} label={transfer.label} run={run} />
          ))}
        </div>
      ) : (
        <p className="bg-app-surface-muted px-4 py-4 text-sm text-(--cds-text-secondary)">
          GitHub로 이관하지 않았습니다.{" "}
          {canTransfer
            ? "코드 수정이 필요하면 GitHub 이슈로 이관하세요."
            : !ticket.project
              ? "이관하려면 먼저 저장소가 연결된 프로젝트에 티켓을 넣으세요."
              : ticket.status === "resolved" || ticket.status === "closed"
                ? "해결·종료된 티켓은 이관할 수 없습니다."
                : "프로젝트에 쓸 수 있는 저장소가 없거나 이 프로젝트의 구성원이 아니어서 이관할 수 없습니다."}
        </p>
      )}

      {dev.history.length ? (
        <div className="mt-3 text-sm">
          <h3 className="mb-1 font-semibold">이전 이관 {dev.history.length}건</h3>
          <ul>
            {dev.history.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 py-1">
                <Tag size="sm" type={TRANSFER_STATUS_TAGS[row.status] ?? "gray"}>
                  {TRANSFER_STATUS_NAMES[row.status] ?? row.status}
                </Tag>
                {row.repository ? <span className="font-mono text-xs">{row.repository}</span> : null}
                {row.issueNumber ? <span className="font-mono">#{row.issueNumber}</span> : null}
                <span className="text-(--cds-text-secondary)">{dateTime(row.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {transferring || analysisDraft ? (
        <TransferModal
          key={analysisDraft ? `${analysisDraft.runId}:${analysisDraft.repositoryId}` : "manual"}
          ticket={ticket}
          targets={targets}
          draft={analysisDraft ?? undefined}
          primary={primary ?? null}
          reload={reload}
          onClose={closeTransfer}
          onDone={(text) => {
            closeTransfer();
            void run(async () => undefined, text);
          }}
        />
      ) : null}
    </section>
  );
}

/** 저장소 하나의 이관 카드. 복구 명령은 카드마다 따로 연다. */
function TransferCard({ ticketId, transfer, label, run }: { ticketId: string; transfer: TransferView; label: string | null; run: Run }) {
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const command = (name: string, body?: Record<string, unknown>) => api("POST", `/tickets/${ticketId}/github-transfers/${transfer.id}/${RECOVERY_PATHS[name]}`, body ? { body } : {});
  return (
    <>
        <div className="border border-(--cds-border-subtle-00) p-4">
          <div className="flex flex-wrap items-center gap-2">
            {label ? <span className="font-semibold">{label}</span> : null}
            <Tag type={TRANSFER_STATUS_TAGS[transfer.status] ?? "gray"}>{TRANSFER_STATUS_NAMES[transfer.status] ?? transfer.status}</Tag>
            <span className="font-mono text-sm">{transfer.repository.fullName}</span>
            {transfer.issue ? (
              <>
                <ExternalLink href={transfer.issue.url}>
                  <span className="font-mono text-sm">#{transfer.issue.number}</span>
                </ExternalLink>
                {transfer.issue.state ? (
                  <Tag size="sm" type={transfer.issue.state === "open" ? "green" : "gray"}>
                    이슈 {ISSUE_STATE_NAMES[transfer.issue.state] ?? transfer.issue.state}
                    {transfer.issue.stateReason ? ` · ${ISSUE_REASON_NAMES[transfer.issue.stateReason] ?? transfer.issue.stateReason}` : ""}
                  </Tag>
                ) : null}
              </>
            ) : null}
          </div>
          <p className="mt-2 break-words text-sm font-semibold">{transfer.title}</p>
          {statusHelp(transfer) ? <p className="mt-1 text-sm text-(--cds-text-secondary)">{statusHelp(transfer)}</p> : null}

          {transfer.errorKind || transfer.errorMessage ? (
            <InlineNotification
              className="mt-3"
              kind={transfer.status === "queued" ? "warning" : "error"}
              lowContrast
              hideCloseButton
              title={transfer.errorKind ? (TRANSFER_ERROR_NAMES[transfer.errorKind] ?? transfer.errorKind) : "오류"}
              subtitle={transfer.errorMessage ?? undefined}
            />
          ) : null}
          {reconcileText(transfer) ? <p className="mt-2 text-sm">{reconcileText(transfer)}</p> : null}

          <div className="mt-3">
            <FactGrid
              items={[
                ["이관한 사람", `${transfer.createdBy.name} · ${dateTime(transfer.createdAt)}`],
                ["최근 변경", dateTime(transfer.updatedAt)],
                ...(transfer.linkKind ? ([["연결 방법", LINK_KIND_NAMES[transfer.linkKind] ?? transfer.linkKind]] as [string, string][]) : []),
                ...(transfer.attempts ? ([["생성 시도", `${transfer.attempts}회`]] as [string, string][]) : []),
                ...(transfer.decisionReason ? ([["관리자 판단 사유", transfer.decisionReason]] as [string, string][]) : []),
                ...(transfer.issue?.syncedAt ? ([["GitHub 기준 시각", dateTime(transfer.issue.syncedAt)]] as [string, string][]) : []),
              ]}
            />
          </div>

          {transfer.issue ? (
            <div className="mt-3">
              <h3 className="mb-1 text-sm font-semibold">연결된 PR {transfer.pullRequests.length}건</h3>
              {transfer.pullRequests.length ? (
                <ul className="text-sm">
                  {transfer.pullRequests.map((pull) => (
                    <li key={pull.number} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                      <ExternalLink href={pull.url}>
                        <span className="font-mono">#{pull.number}</span>
                      </ExternalLink>
                      <span className="min-w-0 break-words">{pull.title}</span>
                      <Tag size="sm" type={PR_STATE_TAGS[pull.state] ?? "gray"}>
                        {PR_STATE_NAMES[pull.state] ?? pull.state}
                      </Tag>
                      {pull.draft && pull.state === "open" ? (
                        <Tag size="sm" type="outline">
                          초안
                        </Tag>
                      ) : null}
                      {pull.mergedAt ? <span className="text-xs text-(--cds-text-secondary)">병합 {dateTime(pull.mergedAt)}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-(--cds-text-secondary)">이 이슈를 닫는 PR이 아직 없습니다. PR 본문에 &quot;Closes #{transfer.issue.number}&quot;처럼 적으면 연결됩니다.</p>
              )}
            </div>
          ) : null}

          {RECOVERY_ORDER.some((name) => transfer.can.includes(name)) ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {transfer.can.includes("retry") ? (
                <Button size="sm" onClick={() => void run(async () => void (await command("retry")), "다시 이관을 요청했습니다.")}>
                  {RECOVERY_LABELS.retry}
                </Button>
              ) : null}
              {transfer.can.includes("reconcile") ? (
                <Button size="sm" kind="tertiary" onClick={() => void run(async () => void (await command("reconcile")), "GitHub의 기존 이슈를 대조했습니다.")}>
                  {RECOVERY_LABELS.reconcile}
                </Button>
              ) : null}
              {(["manual_link", "confirm_not_created", "unlink"] as Recovery[])
                .filter((name) => transfer.can.includes(name))
                .map((name) => (
                  <Button key={name} size="sm" kind={name === "unlink" ? "danger--tertiary" : "tertiary"} onClick={() => setRecovery(name)}>
                    {RECOVERY_LABELS[name]}
                  </Button>
                ))}
            </div>
          ) : null}
        </div>
      {recovery ? <RecoveryModal key={recovery} name={recovery} transfer={transfer} onClose={() => setRecovery(null)} submit={(body, done) => run(async () => void (await command(recovery, body)), done)} /> : null}
    </>
  );
}

const RECOVERY_SPEC: Record<Recovery, { heading: string; helper: string; submit: string; done: string; danger?: boolean }> = {
  manual_link: {
    heading: "이슈 수동 연결",
    helper: "대조로 정리되지 않을 때 같은 저장소의 이슈를 직접 고릅니다. 다른 티켓에 연결된 이슈는 고를 수 없습니다.",
    submit: "연결",
    done: "이슈를 수동으로 연결했습니다.",
  },
  confirm_not_created: {
    heading: "미생성 확정",
    helper: "GitHub에 이슈가 만들어지지 않았다고 확정합니다. 실패 상태가 되고, 다시 시도하거나 일반 경로로 해결할 수 있습니다.",
    submit: "미생성으로 확정",
    done: "이슈가 만들어지지 않았다고 확정했습니다.",
  },
  unlink: {
    heading: "이슈 연결 해제",
    helper: "티켓과 이슈의 연결을 끊습니다. 이슈에 해제 댓글을 남기고 이슈는 닫지 않습니다. 병합된 PR이 있으면 해제할 수 없습니다.",
    submit: "연결 해제",
    done: "이슈 연결을 해제했습니다.",
    danger: true,
  },
};

function RecoveryModal({ name, transfer, onClose, submit }: { name: Recovery; transfer: TransferView; onClose(): void; submit(body: Record<string, unknown>, done: string): Promise<boolean> }) {
  const spec = RECOVERY_SPEC[name];
  const [reason, setReason] = useState("");
  const [issue, setIssue] = useState("");
  const issueNumber = Number(issue);
  const issueOk = name !== "manual_link" || (Number.isInteger(issueNumber) && issueNumber >= 1);
  return (
    <FormModal
      heading={spec.heading}
      submitText={spec.submit}
      danger={spec.danger}
      disabled={!reason.trim() || !issueOk}
      onClose={onClose}
      onSubmit={() => submit(name === "manual_link" ? { issueNumber, reason: reason.trim() } : { reason: reason.trim() }, spec.done)}
    >
      <p className="text-sm">{spec.helper}</p>
      {name === "manual_link" ? (
        <TextInput
          id="manual-issue"
          labelText={`이슈 번호 (${transfer.repository.fullName})`}
          inputMode="numeric"
          placeholder="123"
          value={issue}
          onChange={(e) => setIssue(e.target.value.replace(/\D/g, ""))}
        />
      ) : null}
      <TextArea id="recovery-reason" labelText="사유" helperText="변경 이력에 남습니다." rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormModal>
  );
}

type Preview = { previewId: string; repository: { id: string; fullName: string; isPrivate: boolean }; title: string; body: string; expiresAt: string };
type Note = { kind: "error" | "warning"; text: string };

/**
 * 이관 창: 제목·개발용 요약 → 미리보기(보낼 본문 그대로) → 이관.
 * 제출 키는 창을 여는 동안 하나를 쓴다. 응답을 못 받고 다시 눌러도 이관이 두 번 생기지 않는다.
 */
function TransferModal({
  ticket,
  targets,
  draft,
  primary,
  reload,
  onClose,
  onDone,
}: {
  ticket: DevTicket;
  targets: TransferTarget[];
  draft?: AnalysisDraft;
  primary: { id: string; number: string } | null;
  reload(): Promise<unknown>;
  onClose(): void;
  onDone(text: string): void;
}) {
  const primaryText = (failure: unknown) =>
    failure instanceof ApiFailure && failure.code === "USE_PRIMARY_TICKET" ? `중복 티켓입니다. 대표 티켓${primary ? `(${primary.number})` : ""}에서 이관하세요.` : failureLine(failure);
  const [title, setTitle] = useState(draft?.title ?? ticket.title.slice(0, 256));
  const [summary, setSummary] = useState(draft?.summary ?? "");
  // 기본 저장소가 골라져 있다. 이미 이관한 저장소·쓸 수 없는 저장소는 목록에 없다(API 명세 23.3).
  const [target, setTarget] = useState(draft?.repositoryId ?? (targets.find((t) => t.isDefault) ?? targets[0])?.id ?? "");
  const [routingReason, setRoutingReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const key = useRef(newKey());
  const changedTarget = !!draft && target !== draft.repositoryId;

  async function showPreview() {
    setBusy(true);
    setNote(null);
    try {
      setPreview(await api<Preview>("POST", `/tickets/${ticket.id}/github-transfers/preview`, {
        body: {
          expectedVersion: ticket.version, title: title.trim(), summary: summary.trim(),
          ...(target ? { repositoryId: target } : {}),
          ...(draft ? { analysisRunId: draft.runId, suggestedRepositoryId: draft.repositoryId } : {}),
          ...(changedTarget ? { routingReason: routingReason.trim() } : {}),
        },
      }));
    } catch (failure) {
      if (isConflict(failure)) {
        await reload();
        setNote({ kind: "warning", text: "티켓이 바뀌어 최신 내용을 다시 불러왔습니다. 확인한 뒤 다시 미리보기 하세요." });
      } else setNote({ kind: "error", text: primaryText(failure) });
    } finally {
      setBusy(false);
    }
  }

  async function transfer() {
    if (!preview) return;
    setBusy(true);
    setNote(null);
    try {
      await api("POST", `/tickets/${ticket.id}/github-transfers`, { body: { previewId: preview.previewId }, idempotencyKey: key.current });
      onDone("이관을 요청했습니다. GitHub에 이슈가 만들어지면 연결됩니다.");
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "PREVIEW_STALE") {
        setPreview(null);
        await reload();
        setNote({ kind: "warning", text: "미리보기 뒤 티켓이나 저장소가 바뀌었거나 미리보기가 만료됐습니다. 내용을 확인하고 다시 미리보기 하세요." });
      } else {
        if (failure instanceof ApiFailure && failure.code === "IDEMPOTENCY_CONFLICT") key.current = newKey();
        setNote({ kind: "error", text: primaryText(failure) });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="lg"
      modalHeading={preview ? "이관 미리보기" : draft ? "GitHub 이슈 초안 검토" : "GitHub 이슈로 이관"}
      primaryButtonText={preview ? (draft ? "GitHub 이슈 등록" : "이관") : "미리보기"}
      secondaryButtonText={preview ? "고치기" : "취소"}
      primaryButtonDisabled={busy || (!preview && (!title.trim() || !summary.trim() || (changedTarget && !routingReason.trim()) || (!!draft && !targets.some((item) => item.id === target))))}
      onRequestClose={onClose}
      onSecondarySubmit={() => (preview ? setPreview(null) : onClose())}
      onRequestSubmit={() => void (preview ? transfer() : showPreview())}
    >
      <Stack gap={5}>
        {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
        {preview ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>대상 저장소</span>
              <span className="font-mono font-semibold">{preview.repository.fullName}</span>
              <Tag size="sm" type={preview.repository.isPrivate ? "gray" : "red"}>
                {preview.repository.isPrivate ? "비공개" : "공개"}
              </Tag>
            </div>
            {!preview.repository.isPrivate ? (
              <InlineNotification kind="warning" lowContrast hideCloseButton title="공개 저장소입니다. 누구나 이 이슈를 볼 수 있습니다." subtitle="원본 티켓은 번호만 적고 링크는 넣지 않습니다." />
            ) : null}
            <div>
              <p className="text-xs text-(--cds-text-secondary)">이슈 제목</p>
              <p className="break-words font-semibold">{preview.title}</p>
            </div>
            <div>
              <p className="mb-1 text-xs text-(--cds-text-secondary)">이슈 본문 (이대로 보냅니다)</p>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border border-(--cds-border-subtle-00) bg-app-surface-muted p-3 font-mono text-xs">{preview.body}</pre>
            </div>
            <p className="text-xs text-(--cds-text-secondary)">
              고객 연락처, 고객사 이름, 내부 메모, 첨부는 보내지 않습니다. 마지막 줄의 식별표는 이관할 때 채워집니다. 이 미리보기는 {dateTime(preview.expiresAt)}까지 유효합니다.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm">
              {draft
                ? "AI가 제안한 제목과 요약입니다. 추정한 원인과 공개할 내용을 검토하고 수정하세요. 다음 단계에서 GitHub에 보낼 전체 본문을 확인할 수 있습니다."
                : "티켓 내용 중 GitHub에 보낼 것만 고릅니다. 버그면 재현 절차·기대 결과·환경, 개선이면 기대 결과·완료 기준이 함께 들어갑니다. 다음 단계에서 보낼 본문을 그대로 확인합니다."}
            </p>
            {targets.length > 1 ? (
              <Select id="transfer-repo" labelText="대상 저장소" helperText="이미 이관한 저장소와 지금 쓸 수 없는 저장소는 고를 수 없습니다." value={target} onChange={(e) => setTarget(e.target.value)}>
                {targets.map((t) => (
                  <SelectItem key={t.id} value={t.id} text={`${t.label} · ${t.fullName}${t.isDefault ? " (기본)" : ""}`} />
                ))}
              </Select>
            ) : targets.length === 1 ? (
              <p className="text-sm">
                대상 저장소 <span className="font-semibold">{targets[0].label}</span> <span className="font-mono text-xs">{targets[0].fullName}</span>
              </p>
            ) : null}
            {changedTarget ? (
              <TextArea id="transfer-routing-reason" labelText="추천 저장소를 바꾸는 이유" helperText="이유는 티켓의 결정 기록에 남습니다." maxLength={500} rows={3} value={routingReason} onChange={(e) => setRoutingReason(e.target.value)} />
            ) : null}
            <TextInput id="transfer-title" labelText="이슈 제목" maxLength={256} value={title} onChange={(e) => setTitle(e.target.value)} />
            <TextArea
              id="transfer-summary"
              labelText="개발용 요약"
              helperText="개발자가 알아야 할 문제와 원인 추정, 확인할 곳을 적어 주세요. 고객 이름이나 연락처는 넣지 마세요."
              rows={8}
              maxCount={20000}
              enableCounter
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </>
        )}
      </Stack>
    </Modal>
  );
}
