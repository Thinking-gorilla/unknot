"use client";

import {
  Button, InlineNotification, Modal, RadioButton, RadioButtonGroup, Select, SelectItem, SkeletonText, Stack, Tag, TextArea, TextInput,
} from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { failureLine, Facts, type BaseDetail } from "@/components/ticket-detail";
import {
  api, ApiFailure, dateTime, DEPLOY_RESULT_NAMES, isConflict, ISSUE_REASON_NAMES, ISSUE_STATE_NAMES, LINK_KIND_NAMES, MISSING_NAMES, newKey, PR_STATE_NAMES,
  PR_STATE_TAGS, QA_RESULT_NAMES, TRANSFER_ERROR_NAMES, TRANSFER_STATUS_NAMES, TRANSFER_STATUS_TAGS,
} from "@/lib/api";
import type { AnalysisDraft } from "@/lib/ticket-analysis";

// ── 응답 모양(서버 transferView·developmentOf, API 명세 14.5·15.4) ──

export type TransferView = {
  id: string;
  status: string;
  repository: { id: string; fullName: string };
  title: string;
  issue: { number: number; url: string | null; state: string | null; stateReason: string | null; syncedAt: string | null } | null;
  pullRequests: { number: number; title: string; url: string; state: string; draft: boolean; mergedAt: string | null }[];
  errorKind: string | null;
  errorMessage: string | null;
  attempts: number;
  reconciledAt: string | null;
  reconcileCandidates: number | null;
  linkKind: string | null;
  decisionReason: string | null;
  can: string[];
  createdBy: { name: string };
  createdAt: string;
  updatedAt: string;
};
export type TransferTarget = { id: string; label: string; fullName: string; isDefault: boolean };
export type Development = {
  transfer: TransferView | null;
  /** 저장소별 진행 중·연결 이관(API 명세 23.3). */
  transfers?: (TransferView & { label: string | null })[];
  transferTargets?: TransferTarget[];
  history: { id: string; status: string; issueNumber: number | null; repository?: string | null; createdAt: string }[];
  resolutionPath: "normal" | "pending" | "code_change";
  changeSet: { version: number; items: number; ready: { qa: boolean; deploy: boolean } } | null;
};
type DevTicket = BaseDetail & { development: Development; project: { id: string; name: string } | null };
type Run = (action: () => Promise<void>, done?: string) => Promise<boolean>;

/** 해결에 빠진 조건(코드·상태 정의서 11.1). 서버의 missing 과 같은 규칙. */
export const missingOf = (ready: { qa: boolean; deploy: boolean }) => (ready.deploy ? [] : ready.qa ? ["deploy"] : ["qa", "deploy"]);
export const missingText = (missing: string[]) => missing.map((code) => MISSING_NAMES[code] ?? code).join(", ");

/** 이관이 진행 중이라 화면을 자주 다시 읽어야 하는지. */
export const transferMoving = (status?: string | null) => status === "queued" || status === "in_progress";

const ExternalLink = ({ href, children }: { href: string | null; children: ReactNode }) =>
  href ? (
    <a className="cds--link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

/** 바꾸는 창 하나의 틀. 실패해도 입력은 남긴다. */
function FormModal(props: { heading: string; submitText: string; danger?: boolean; disabled?: boolean; size?: "sm" | "md" | "lg"; onClose(): void; onSubmit(): Promise<boolean>; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      size={props.size ?? "md"}
      danger={props.danger}
      modalHeading={props.heading}
      primaryButtonText={props.submitText}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || props.disabled}
      onRequestClose={props.onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const ok = await props.onSubmit();
        setBusy(false);
        if (ok) props.onClose();
      }}
    >
      <Stack gap={5}>{props.children}</Stack>
    </Modal>
  );
}

/** 짧은 사실 여러 개를 두 칸으로. */
function FactGrid({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 text-sm sm:grid-cols-2">
      {items.map(([label, value]) => (
        <div key={label} className="py-1">
          <dt className="text-xs text-(--cds-text-secondary)">{label}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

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

// ── QA·운영 배포 확인 ────────────────────────────────────────────

type QaView = {
  id: string;
  result: string;
  changeSetVersion: number;
  changeSet: {
    pullRequests: { number: number; mergeCommitSha: string | null; repository?: { id: string; fullName: string } }[];
    refs: { kind: string; reference: string; repository?: { id: string; fullName: string } }[];
  } | null;
  note: string;
  evidenceUrl: string | null;
  recordedBy: { name: string };
  recordedAt: string;
  current: boolean;
};
type RepoRef = { id: string; label: string; fullName: string };
type VerificationView = {
  repository?: RepoRef;
  id: string;
  qaResultId: string;
  source: string;
  deployment: { id: string } | null;
  rolledBack: boolean;
  versionRef: string;
  verifiedAt: string;
  result: string;
  evidence: string;
  reason: string;
  recordedBy: { name: string };
  createdAt: string;
};
type ChangeSet = {
  resolutionPath: string;
  version: number;
  pullRequests: {
    repository: RepoRef;
    number: number;
    title: string;
    url: string;
    mergedAt: string | null;
    mergeCommitSha: string | null;
    excluded: { at: string; by: { name: string }; reason: string | null } | null;
  }[];
  refs: { repository: RepoRef; id: string; kind: string; reference: string; reason: string; addedBy: { name: string }; createdAt: string }[];
  items: number;
  qa: QaView | null;
  verification: VerificationView | null;
  /** 변경 저장소마다 최신 QA를 가리키는 마지막 확인(API 명세 23.3). */
  repositories: (RepoRef & { verification: VerificationView | null; deployed: boolean })[];
  ready: { qa: boolean; deploy: boolean };
  can: string[];
};
type Dialog = { kind: "reference" } | { kind: "qa" } | { kind: "deploy"; repository: RepoRef } | { kind: "exclude"; prNumber: number; repository: RepoRef };

const REF_KIND_NAMES: Record<string, string> = { commit: "커밋", release: "릴리스" };
const isHttp = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());
/** datetime-local 칸의 값(브라우저 시간대, 초까지). */
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={ok ? "font-semibold text-app-success" : "text-(--cds-text-secondary)"}>{ok ? "✓" : "○"} {children}</span>;
}

/**
 * SCR-12의 "QA·운영 배포 확인" 항목(API 명세 15장). 코드 변경 티켓만 보인다.
 * 해결하려면 지금 변경 집합 버전의 QA 통과와, 그 QA를 가리키는 운영 반영 확인(성공)이 있어야 한다.
 */
export function VerificationSection({ ticket, run }: { ticket: DevTicket; run: Run }) {
  const [set, setSet] = useState<ChangeSet | null>(null);
  const [loadError, setLoadError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const changeSetVersion = ticket.development.changeSet?.version;
  const load = useCallback(
    () =>
      api<ChangeSet>("GET", `/tickets/${ticket.id}/change-set`).then(
        (next) => {
          setSet(next);
          setLoadError("");
        },
        (failure) => setLoadError(failureLine(failure)),
      ),
    [ticket.id],
  );
  // 티켓이 바뀌면(웹훅의 병합, 다른 사람의 기록) 다시 읽는다.
  useEffect(() => {
    void load();
  }, [load, ticket.version, changeSetVersion]);

  /** 기록하고 티켓과 변경 집합을 다시 읽는다. 버전 충돌이면 run 이 최신 티켓을 읽고 알린다. */
  const act = async (action: () => Promise<unknown>, done: string) => {
    const ok = await run(async () => void (await action()), done);
    await load();
    return ok;
  };

  if (loadError && !set) return <InlineNotification className="mt-10" kind="error" lowContrast hideCloseButton title="QA·운영 배포 확인을 읽지 못했습니다." subtitle={loadError} />;
  if (!set)
    return (
      <section className="mt-10">
        <h2 className="mb-3 text-lg font-semibold">QA·운영 배포 확인</h2>
        <SkeletonText paragraph lineCount={4} />
      </section>
    );
  if (set.resolutionPath !== "code_change") return null;

  const can = set.can;
  const open = can.includes("add_reference");
  const qa = set.qa;
  const missing = missingOf(set.ready);
  // 참조를 더할 수 있는 저장소: 티켓의 연결 이관 저장소(코드·상태 정의서 19.4).
  const linkedRepos: RepoRef[] = (ticket.development.transfers ?? [])
    .filter((t) => t.status === "linked")
    .map((t) => ({ id: t.repository.id, label: t.label ?? t.repository.fullName, fullName: t.repository.fullName }));
  const multi = new Set([...set.pullRequests.map((p) => p.repository.id), ...set.refs.map((r) => r.repository.id), ...linkedRepos.map((r) => r.id)]).size > 1;
  const missingRepos = set.ready.qa ? set.repositories.filter((r) => !r.deployed).map((r) => r.label) : [];
  // 수동 입력은 QA 기록자가 아닌 사람만, 배포 기록 근거는 QA 기록자도 할 수 있다(코드·상태 정의서 15.5).
  const projectId = ticket.project?.id ?? null;
  const manualAllowed = can.includes("verify_deploy");
  const recordAllowed = can.includes("verify_deploy_record");
  const deployBlocked =
    !manualAllowed && open
      ? set.ready.qa
        ? recordAllowed
          ? "이 QA를 기록한 사람은 직접 입력으로 확인할 수 없습니다. 저장소 배포 기록을 근거로는 확인할 수 있습니다."
          : "이 QA를 기록한 사람은 운영 반영을 확인할 수 없습니다. 다른 담당자나 관리자가 확인해야 합니다."
        : "지금 변경 집합의 QA 통과가 있어야 확인할 수 있습니다."
      : null;
  const snapshot = qa?.changeSet ? [...qa.changeSet.pullRequests.map((p) => `PR #${p.number}`), ...qa.changeSet.refs.map((r) => `${REF_KIND_NAMES[r.kind] ?? r.kind} ${r.reference.slice(0, 12)}`)] : [];

  return (
    <section className="mt-10">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">QA·운영 배포 확인</h2>
        <div className="flex flex-wrap gap-4 text-sm">
          <Check ok={set.ready.qa}>QA 통과</Check>
          <Check ok={set.ready.deploy}>운영 반영</Check>
        </div>
      </div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">
        변경 집합 버전 {set.version} · 항목 {set.items}건.{" "}
        {set.ready.deploy ? "해결 조건을 채웠습니다." : `해결하려면 ${missingText(missing)}${missingRepos.length ? `(${missingRepos.join(", ")})` : ""}이 필요합니다.`} 변경 집합이 바뀌면 버전이 오르고 QA와 운영 반영 확인을 다시 해야 합니다.
      </p>
      {!open ? <p className="mb-3 text-sm text-(--cds-text-secondary)">해결·종료된 티켓은 기록을 바꿀 수 없습니다. 다시 열면 새 버전으로 다시 확인합니다.</p> : null}

      <div className="border border-(--cds-border-subtle-00) p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">변경 집합</h3>
          {can.includes("add_reference") ? (
            <Button size="sm" kind="ghost" onClick={() => setDialog({ kind: "reference" })}>
              참조 더하기
            </Button>
          ) : null}
        </div>
        {set.pullRequests.length === 0 && set.refs.length === 0 ? (
          <p className="text-sm text-(--cds-text-secondary)">비어 있습니다. 연결된 이슈를 닫는 PR이 병합되면 자동으로 들어오고, 커밋이나 릴리스를 참조로 더할 수도 있습니다.</p>
        ) : (
          <ul className="text-sm">
            {set.pullRequests.map((pull) => (
              <li key={`${pull.repository.id}-${pull.number}`} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                {multi ? (
                  <Tag size="sm" type="cool-gray" title={pull.repository.fullName}>
                    {pull.repository.label}
                  </Tag>
                ) : null}
                <span className={pull.excluded ? "text-(--cds-text-helper) line-through" : ""}>
                  <ExternalLink href={pull.url}>
                    <span className="font-mono">PR #{pull.number}</span>
                  </ExternalLink>{" "}
                  {pull.title}
                </span>
                {pull.mergeCommitSha ? <span className="font-mono text-xs text-(--cds-text-secondary)">{pull.mergeCommitSha.slice(0, 7)}</span> : null}
                {pull.mergedAt ? <span className="text-xs text-(--cds-text-secondary)">병합 {dateTime(pull.mergedAt)}</span> : null}
                {pull.excluded ? (
                  <span className="text-xs text-(--cds-text-secondary)">
                    제외 · {pull.excluded.by.name} · {dateTime(pull.excluded.at)}
                    {pull.excluded.reason ? ` · ${pull.excluded.reason}` : ""}
                  </span>
                ) : can.includes("exclude_pull_request") ? (
                  <Button size="sm" kind="ghost" onClick={() => setDialog({ kind: "exclude", prNumber: pull.number, repository: pull.repository })}>
                    제외
                  </Button>
                ) : null}
              </li>
            ))}
            {set.refs.map((ref) => (
              <li key={ref.id} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                {multi ? (
                  <Tag size="sm" type="cool-gray" title={ref.repository.fullName}>
                    {ref.repository.label}
                  </Tag>
                ) : null}
                <Tag size="sm" type="outline">
                  {REF_KIND_NAMES[ref.kind] ?? ref.kind}
                </Tag>
                <span className="break-all font-mono">{ref.reference}</span>
                <span className="text-xs text-(--cds-text-secondary)">
                  {ref.reason} · {ref.addedBy.name} · {dateTime(ref.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="border border-(--cds-border-subtle-00) p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">최신 QA</h3>
            {can.includes("record_qa") ? (
              <Button size="sm" kind="tertiary" onClick={() => setDialog({ kind: "qa" })}>
                QA 결과 기록
              </Button>
            ) : null}
          </div>
          {open && !can.includes("record_qa") && set.items === 0 ? <p className="mb-2 text-xs text-(--cds-text-secondary)">변경 집합이 비어 있어 QA를 기록할 수 없습니다.</p> : null}
          {qa ? (
            <div className="text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Tag size="sm" type={qa.result === "passed" ? "green" : "red"}>
                  {QA_RESULT_NAMES[qa.result] ?? qa.result}
                </Tag>
                <span>버전 {qa.changeSetVersion}</span>
                {qa.current ? (
                  <Tag size="sm" type="blue">
                    지금 버전
                  </Tag>
                ) : (
                  <Tag size="sm" type="warm-gray">
                    이전 버전
                  </Tag>
                )}
              </div>
              {!qa.current ? <p className="mt-1 text-xs text-app-danger-emphasis">변경 집합이 바뀌어 이 결과는 더 이상 쓰이지 않습니다. 지금 버전으로 다시 QA를 기록하세요.</p> : null}
              <p className="mt-2 whitespace-pre-wrap break-words">{qa.note}</p>
              {qa.evidenceUrl ? (
                <p className="mt-1 break-all">
                  근거{" "}
                  <a className="cds--link" href={qa.evidenceUrl} target="_blank" rel="noreferrer">
                    {qa.evidenceUrl}
                  </a>
                </p>
              ) : null}
              {snapshot.length ? <p className="mt-1 text-xs text-(--cds-text-secondary)">기록 당시 항목: {snapshot.join(", ")}</p> : null}
              <p className="mt-1 text-xs text-(--cds-text-secondary)">
                {qa.recordedBy.name} · {dateTime(qa.recordedAt)}
              </p>
            </div>
          ) : (
            <p className="text-sm text-(--cds-text-secondary)">아직 기록이 없습니다.</p>
          )}
        </div>

        <div className="border border-(--cds-border-subtle-00) p-4">
          <div className="mb-2">
            <h3 className="text-sm font-semibold">운영 반영 확인{set.repositories.length > 1 ? ` · 저장소 ${set.repositories.length}개` : ""}</h3>
            {set.repositories.length > 1 ? <p className="text-xs text-(--cds-text-secondary)">변경이 들어간 저장소마다 운영 반영을 확인해야 해결할 수 있습니다.</p> : null}
          </div>
          {deployBlocked ? <p className="mb-2 text-xs text-(--cds-text-secondary)">{deployBlocked}</p> : null}
          {set.repositories.length === 0 ? <p className="text-sm text-(--cds-text-secondary)">변경 집합이 비어 있습니다.</p> : null}
          <ul className="flex flex-col gap-3">
            {set.repositories.map((repo) => (
              <li key={repo.id} className={set.repositories.length > 1 ? "border-t border-(--cds-border-subtle-00) pt-3 first:border-t-0 first:pt-0" : ""}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    {set.repositories.length > 1 || multi ? <span className="font-semibold">{repo.label}</span> : null}
                    <Check ok={repo.deployed}>{repo.deployed ? "반영 확인" : "확인 필요"}</Check>
                  </span>
                  {manualAllowed || recordAllowed ? (
                    <Button size="sm" kind="tertiary" onClick={() => setDialog({ kind: "deploy", repository: repo })}>
                      운영 반영 확인
                    </Button>
                  ) : null}
                </div>
                {repo.verification ? (
                  <VerificationText verification={repo.verification} />
                ) : (
                  <p className="mt-1 text-sm text-(--cds-text-secondary)">{qa ? "최신 QA에 대한 확인이 없습니다." : "QA 통과 뒤에 기록합니다."}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {dialog?.kind === "reference" ? (
        <ReferenceModal
          repositories={linkedRepos}
          onClose={() => setDialog(null)}
          onSubmit={(body) => act(() => api("POST", `/tickets/${ticket.id}/change-set/items`, { body: { action: "add_reference", changeSetVersion: set.version, ...body } }), "참조를 더했습니다. QA를 다시 기록해야 합니다.")}
        />
      ) : null}
      {dialog?.kind === "exclude" ? (
        <ExcludeModal
          prNumber={dialog.prNumber}
          label={multi ? dialog.repository.label : null}
          onClose={() => setDialog(null)}
          onSubmit={(reason) =>
            act(
              () =>
                api("POST", `/tickets/${ticket.id}/change-set/items`, {
                  body: { action: "exclude_pull_request", changeSetVersion: set.version, prNumber: dialog.prNumber, repositoryId: dialog.repository.id, reason },
                }),
              `${multi ? `${dialog.repository.label} ` : ""}PR #${dialog.prNumber}을 변경 집합에서 뺐습니다. QA를 다시 기록해야 합니다.`,
            )
          }
        />
      ) : null}
      {dialog?.kind === "qa" ? (
        <QaModal
          set={set}
          onClose={() => setDialog(null)}
          onSubmit={(body) => act(() => api("POST", `/tickets/${ticket.id}/qa-results`, { body: { changeSetVersion: set.version, ...body } }), "QA 결과를 기록했습니다.")}
        />
      ) : null}
      {dialog?.kind === "deploy" && qa ? (
        <DeployModal
          qa={qa}
          repository={dialog.repository}
          projectId={recordAllowed ? projectId : null}
          manualAllowed={manualAllowed}
          onClose={() => setDialog(null)}
          onSubmit={(body) =>
            act(async () => {
              try {
                return await api("POST", `/tickets/${ticket.id}/deploy-verifications`, { body: { qaResultId: qa.id, ...body, ...("deploymentId" in body ? {} : { repositoryId: dialog.repository.id }) } });
              } catch (failure) {
                if (failure instanceof ApiFailure && failure.fieldCode("deploymentId")) {
                  throw new ApiFailure(422, failure.code, "이 배포를 근거로 쓸 수 없습니다. 운영 환경에 성공했고 롤백되지 않았으며, 이 저장소의 PR 병합 커밋이 모두 포함된 QA 기록 뒤의 배포여야 합니다.");
                }
                throw failure;
              }
            }, `${set.repositories.length > 1 ? `${dialog.repository.label} ` : ""}운영 반영 확인을 기록했습니다.`)
          }
        />
      ) : null}
    </section>
  );
}

/** 저장소 하나의 마지막 운영 반영 확인. */
function VerificationText({ verification }: { verification: VerificationView }) {
  return (
    <div className="mt-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Tag size="sm" type={verification.result === "success" ? "green" : "red"}>
          {DEPLOY_RESULT_NAMES[verification.result] ?? verification.result}
        </Tag>
        <span className="font-mono">{verification.versionRef}</span>
        {verification.source === "manual" ? <span className="text-xs text-(--cds-text-secondary)">수동 확인</span> : <span className="text-xs text-(--cds-text-secondary)">배포 기록 근거</span>}
        {verification.rolledBack ? (
          <Tag size="sm" type="red">
            반영 취소됨
          </Tag>
        ) : null}
      </div>
      {verification.rolledBack ? <p className="mt-1 text-xs text-app-danger-emphasis">근거로 삼은 배포가 롤백되어 이 확인은 운영 반영 조건을 채우지 않습니다. 다시 배포한 기록으로 확인하세요.</p> : null}
      {verification.result !== "success" ? <p className="mt-1 text-xs text-app-danger-emphasis">운영 반영이 실패로 기록됐습니다. 다시 확인해 성공을 기록해야 해결할 수 있습니다.</p> : null}
      <Facts
        items={[
          ["확인 시각", dateTime(verification.verifiedAt)],
          ["근거", verification.evidence],
          ["사유", verification.reason],
          ["기록", `${verification.recordedBy.name} · ${dateTime(verification.createdAt)}`],
        ]}
      />
    </div>
  );
}

function ReferenceModal({
  repositories,
  onClose,
  onSubmit,
}: {
  repositories: RepoRef[];
  onClose(): void;
  onSubmit(body: { kind: string; reference: string; reason: string; repositoryId?: string }): Promise<boolean>;
}) {
  const [repositoryId, setRepositoryId] = useState(repositories.length === 1 ? repositories[0].id : "");
  const [kind, setKind] = useState("commit");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const value = kind === "commit" ? reference.trim().toLowerCase() : reference.trim();
  const badCommit = kind === "commit" && !!value && !/^[0-9a-f]{7,40}$/.test(value);
  return (
    <FormModal
      heading="변경 집합에 참조 더하기"
      submitText="더하기"
      disabled={!value || badCommit || !reason.trim() || (repositories.length > 1 && !repositoryId)}
      onClose={onClose}
      onSubmit={() => onSubmit({ kind, reference: value, reason: reason.trim(), ...(repositoryId ? { repositoryId } : {}) })}
    >
      <p className="text-sm">PR 없이 반영한 커밋이나 릴리스를 변경 집합에 넣습니다. 더하면 버전이 올라 QA와 운영 반영 확인을 다시 해야 합니다.</p>
      {repositories.length > 1 ? (
        <Select id="ref-repo" labelText="저장소" helperText="이 티켓을 이관한 저장소 가운데 고릅니다. 그 저장소의 운영 반영 확인이 필요해집니다." value={repositoryId} onChange={(e) => setRepositoryId(e.target.value)}>
          <SelectItem value="" text="고르세요" />
          {repositories.map((repo) => (
            <SelectItem key={repo.id} value={repo.id} text={`${repo.label} · ${repo.fullName}`} />
          ))}
        </Select>
      ) : null}
      <Select id="ref-kind" labelText="종류" value={kind} onChange={(e) => setKind(e.target.value)}>
        <SelectItem value="commit" text="커밋" />
        <SelectItem value="release" text="릴리스" />
      </Select>
      <TextInput
        id="ref-value"
        labelText={kind === "commit" ? "커밋 SHA" : "릴리스 이름"}
        helperText={kind === "commit" ? "16진수 7 ~ 40자" : "예: v1.4.2"}
        maxLength={kind === "commit" ? 40 : 200}
        invalid={badCommit}
        invalidText="16진수 7 ~ 40자로 적어 주세요."
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      <TextArea id="ref-reason" labelText="사유" rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormModal>
  );
}

function ExcludeModal({ prNumber, label, onClose, onSubmit }: { prNumber: number; label: string | null; onClose(): void; onSubmit(reason: string): Promise<boolean> }) {
  const [reason, setReason] = useState("");
  return (
    <FormModal heading={`${label ? `${label} ` : ""}PR #${prNumber} 제외`} submitText="제외" danger disabled={!reason.trim()} onClose={onClose} onSubmit={() => onSubmit(reason.trim())}>
      <p className="text-sm">이 티켓과 상관없는 병합 PR을 변경 집합에서 뺍니다. 목록에는 줄을 그어 남고, 버전이 올라 QA와 운영 반영 확인을 다시 해야 합니다.</p>
      <TextArea id="exclude-reason" labelText="사유" helperText="변경 이력에 남습니다." rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormModal>
  );
}

function QaModal({ set, onClose, onSubmit }: { set: ChangeSet; onClose(): void; onSubmit(body: { result: string; note: string; evidenceUrl?: string }): Promise<boolean> }) {
  const [result, setResult] = useState("passed");
  const [note, setNote] = useState("");
  const [evidence, setEvidence] = useState("");
  const badUrl = !!evidence.trim() && !isHttp(evidence);
  return (
    <FormModal
      heading="QA 결과 기록"
      submitText="기록"
      disabled={!note.trim() || badUrl}
      onClose={onClose}
      onSubmit={() => onSubmit({ result, note: note.trim(), ...(evidence.trim() ? { evidenceUrl: evidence.trim() } : {}) })}
    >
      <p className="text-sm">
        변경 집합 버전 {set.version}(항목 {set.items}건)으로 기록합니다. 같은 버전에 여러 번 기록할 수 있고 마지막 기록이 최신입니다.
      </p>
      <RadioButtonGroup legendText="결과" name="qa-result" valueSelected={result} onChange={(value) => setResult(String(value))}>
        <RadioButton id="qa-passed" labelText="통과" value="passed" />
        <RadioButton id="qa-failed" labelText="실패" value="failed" />
      </RadioButtonGroup>
      <TextArea id="qa-note" labelText="확인 내용" rows={4} maxCount={2000} enableCounter value={note} onChange={(e) => setNote(e.target.value)} />
      <TextInput
        id="qa-evidence"
        labelText="근거 주소 (선택)"
        placeholder="https://"
        maxLength={500}
        invalid={badUrl}
        invalidText="http 또는 https 주소로 적어 주세요."
        value={evidence}
        onChange={(e) => setEvidence(e.target.value)}
      />
    </FormModal>
  );
}

type DeployBody = { versionRef: string; verifiedAt: string; result: string; evidence: string; reason: string } | { deploymentId: string; reason: string };
type Candidate = { id: string; kind: string; environment: string | null; isProduction: boolean; result: string; version: string | null; commitSha: string | null; occurredAt: string; rolledBackAt: string | null };

/**
 * 운영 반영 확인. 저장소 배포 기록을 고르는 방식(API 명세 19.3)과 직접 입력(M4)이 있다.
 * 직접 입력은 QA를 기록한 사람이 할 수 없고, 배포 기록은 누구나(쓰기 권한자) 고를 수 있다.
 */
function DeployModal({
  qa,
  repository,
  projectId,
  manualAllowed,
  onClose,
  onSubmit,
}: {
  qa: QaView;
  repository: RepoRef;
  projectId: string | null;
  manualAllowed: boolean;
  onClose(): void;
  onSubmit(body: DeployBody): Promise<boolean>;
}) {
  // 창을 연 시각. 확인 시각의 기본값이자 상한이다(서버는 보낸 시각 기준으로 다시 확인한다).
  const [opened] = useState(() => new Date());
  const [mode, setMode] = useState<"record" | "manual">(projectId ? "record" : "manual");
  const [form, setForm] = useState(() => ({ versionRef: "", verifiedAt: localInput(opened), result: "success", evidence: "", reason: "" }));
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [choice, setChoice] = useState("");
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const at = new Date(form.verifiedAt);
  const badTime = Number.isNaN(at.getTime()) || at.getTime() > opened.getTime() + 999 || at.getTime() < new Date(qa.recordedAt).getTime() - 999;

  useEffect(() => {
    if (!projectId) return;
    // 운영·성공·롤백되지 않았고 QA 기록 뒤의 배포만 근거가 된다(코드·상태 정의서 15.5).
    api<{ items: Candidate[] }>("GET", `/projects/${projectId}/deployments?kind=deployment&result=success&repository=${encodeURIComponent(repository.id)}&limit=100`).then(
      (page) =>
        setCandidates(
          page.items.filter((r) => r.kind === "deployment" && r.result === "success" && r.isProduction && !r.rolledBackAt && new Date(r.occurredAt).getTime() >= new Date(qa.recordedAt).getTime()),
        ),
      (failure) => setLoadError(failureLine(failure)),
    );
  }, [projectId, qa.recordedAt, repository.id]);

  const manualBlocked = mode === "manual" && !manualAllowed;
  const disabled =
    !form.reason.trim() || manualBlocked || (mode === "record" ? !choice : !form.versionRef.trim() || !form.evidence.trim() || badTime);
  return (
    <FormModal
      heading={`운영 반영 확인 · ${repository.label}`}
      submitText="기록"
      disabled={disabled}
      onClose={onClose}
      onSubmit={() =>
        onSubmit(
          mode === "record"
            ? { deploymentId: choice, reason: form.reason.trim() }
            : { versionRef: form.versionRef.trim(), verifiedAt: at.toISOString(), result: form.result, evidence: form.evidence.trim(), reason: form.reason.trim() },
        )
      }
    >
      <p className="text-sm">
        {qa.recordedBy.name}님이 {dateTime(qa.recordedAt)}에 기록한 QA 통과(버전 {qa.changeSetVersion})가 <span className="font-mono">{repository.fullName}</span>의 운영에 반영됐는지 기록합니다.
      </p>
      {projectId ? (
        <RadioButtonGroup legendText="근거" name="deploy-mode" valueSelected={mode} onChange={(value) => setMode(value === "manual" ? "manual" : "record")}>
          <RadioButton id="deploy-mode-record" labelText="저장소 배포 기록에서 고르기" value="record" />
          <RadioButton id="deploy-mode-manual" labelText="직접 입력" value="manual" />
        </RadioButtonGroup>
      ) : null}
      {mode === "record" ? (
        <>
          <p className="text-xs text-(--cds-text-secondary)">
            운영 환경에 성공했고 롤백되지 않은, QA 기록 뒤의 배포만 고를 수 있습니다. 변경 집합의 PR 병합 커밋이 모두 그 배포에 포함돼야 하며 서버가 GitHub에서 확인합니다. 반영 버전과 확인 시각은 배포 기록의 값을 씁니다.
          </p>
          {loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null}
          {!candidates ? (
            loadError ? null : <SkeletonText paragraph lineCount={3} />
          ) : candidates.length === 0 ? (
            <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">고를 수 있는 운영 배포가 없습니다. GitHub에서 운영에 배포한 뒤 다시 열거나 직접 입력하세요.</p>
          ) : (
            <RadioButtonGroup legendText="운영 배포 (최근 순)" name="deploy-record" orientation="vertical" valueSelected={choice} onChange={(value) => setChoice(String(value))}>
              {candidates.map((record) => (
                <RadioButton
                  key={record.id}
                  id={`deploy-record-${record.id}`}
                  value={record.id}
                  labelText={`${record.version ?? record.commitSha?.slice(0, 7) ?? record.id.slice(0, 8)} · ${record.environment ?? "—"} · ${dateTime(record.occurredAt)}${record.version && record.commitSha ? ` · ${record.commitSha.slice(0, 7)}` : ""}`}
                />
              ))}
            </RadioButtonGroup>
          )}
        </>
      ) : manualBlocked ? (
        <InlineNotification kind="warning" lowContrast hideCloseButton title="이 QA를 기록한 사람은 직접 입력으로 확인할 수 없습니다." subtitle="저장소 배포 기록을 고르거나 다른 담당자에게 확인을 맡기세요." />
      ) : (
        <>
          <p className="text-xs text-(--cds-text-secondary)">직접 입력은 QA를 기록한 사람이 아닌 다른 사람이 합니다.</p>
          <TextInput id="deploy-version" labelText="반영 버전" helperText="배포한 버전이나 태그, 커밋" maxLength={100} value={form.versionRef} onChange={(e) => set({ versionRef: e.target.value })} />
          <TextInput
            id="deploy-at"
            type="datetime-local"
            step={1}
            labelText="확인 시각"
            helperText="QA 기록 뒤, 지금 이전이어야 합니다."
            min={localInput(new Date(qa.recordedAt))}
            max={localInput(opened)}
            invalid={badTime}
            invalidText="QA 기록 뒤이고 지금 이전인 시각으로 적어 주세요."
            value={form.verifiedAt}
            onChange={(e) => set({ verifiedAt: e.target.value })}
          />
          <RadioButtonGroup legendText="결과" name="deploy-result" valueSelected={form.result} onChange={(value) => set({ result: String(value) })}>
            <RadioButton id="deploy-success" labelText="성공" value="success" />
            <RadioButton id="deploy-failed" labelText="실패" value="failed" />
          </RadioButtonGroup>
          <TextInput id="deploy-evidence" labelText="근거" helperText="배포 기록 주소나 운영에서 확인한 내용" maxLength={500} value={form.evidence} onChange={(e) => set({ evidence: e.target.value })} />
        </>
      )}
      <TextArea
        id="deploy-reason"
        labelText="사유"
        helperText={mode === "record" ? "이 배포를 근거로 삼은 이유. 변경 이력에 남습니다." : "수동으로 확인한 이유. 변경 이력에 남습니다."}
        rows={3}
        maxCount={500}
        enableCounter
        value={form.reason}
        onChange={(e) => set({ reason: e.target.value })}
      />
    </FormModal>
  );
}
