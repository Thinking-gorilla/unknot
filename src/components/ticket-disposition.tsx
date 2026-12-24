"use client";

import { InlineNotification, Select, SelectItem, SelectItemGroup, Stack, TextArea } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api, ApiFailure, DISPOSITION_NAMES, failureText, isConflict } from "@/lib/api";

const RESOLVING = ["already_fixed", "config_change"];
const CLOSING = ["duplicate", "cannot_reproduce", "approval_rejected", "withdrawn", "invalid"];
const HELP: Record<string, string> = {
  already_fixed: "이미 배포된 버전에서 해결된 문제입니다. 해결로 바꾸고 요청자 확인을 기다립니다.",
  config_change: "코드 배포 없이 설정만 바꿔 해결했습니다. 해결로 바꾸고 요청자 확인을 기다립니다.",
  duplicate: "대표 티켓이 지정된 중복 티켓만 고를 수 있습니다. 종료합니다.",
  cannot_reproduce: "재현하지 못해 종료합니다.",
  approval_rejected: "최근 사전 승인 요청이 거절된 티켓만 고를 수 있습니다. 종료합니다.",
  withdrawn: "요청자가 요청을 거둬 종료합니다.",
  invalid: "스팸이나 잘못된 접수입니다. 고객에게 안내하지 않고 알림도 보내지 않습니다.",
};

/**
 * 배포 없는 처분(API 명세 22.2, 코드·상태 정의서 18.2).
 * 해결형은 처리 중·답변 대기에서, 종료형은 접수·처리 중·답변 대기에서 고른다.
 */
export function DispositionModal<T>({
  ticket,
  onClose,
  onDone,
  onConflict,
}: {
  ticket: { id: string; status: string; version: number; assignee: { id: string; name: string } | null };
  onClose(): void;
  onDone(next: T, text: string): void;
  onConflict(): void;
}) {
  const working = ticket.status === "in_progress" || ticket.status === "waiting_for_requester";
  const [reason, setReason] = useState(working ? "already_fixed" : "cannot_reproduce");
  const [evidence, setEvidence] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const resolving = RESOLVING.includes(reason);
  const silent = reason === "invalid";
  const code = (name: string) => (failure instanceof ApiFailure ? failure.fieldCode(name) : undefined);

  const errorText = (() => {
    if (!failure) return "";
    if (code("reason") === "NOT_ALLOWED") return "대표 관계·거절 기록이 없거나, 병합된 PR이 있어 이 사유를 쓸 수 없습니다.";
    if (code("assigneeId") === "REQUIRED") return "해결형 처분은 담당자가 정해져 있어야 합니다. 오른쪽에서 먼저 배정하세요.";
    if (failure instanceof ApiFailure && failure.code === "INVALID_TRANSITION") return "지금 상태에서는 이 사유를 고를 수 없습니다.";
    if (failure instanceof ApiFailure && failure.code === "ACTION_NOT_ALLOWED") return "처분은 이 티켓의 담당자나 관리자만 기록할 수 있습니다.";
    if (failure instanceof ApiFailure && failure.fields.length && !code("reason")) return "";
    return failureText(failure);
  })();

  return (
    <Modal
      open
      size="md"
      modalHeading="배포 없는 처분"
      primaryButtonText={busy ? "기록하는 중…" : resolving ? "해결로 기록" : "종료로 기록"}
      secondaryButtonText="취소"
      danger={!resolving}
      primaryButtonDisabled={busy || !evidence.trim() || (!silent && !message.trim())}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setFailure(null);
        try {
          const result = await api<{ ticket: T }>("POST", `/tickets/${ticket.id}/no-deploy-dispositions`, {
            body: { expectedVersion: ticket.version, reason, evidence: evidence.trim(), ...(silent ? {} : { customerMessage: message.trim() }) },
          });
          onDone(result.ticket, resolving ? `‘${DISPOSITION_NAMES[reason]}’ 처분으로 해결했습니다. 요청자 확인을 기다립니다.` : `‘${DISPOSITION_NAMES[reason]}’ 처분으로 종료했습니다.`);
        } catch (error) {
          if (isConflict(error)) return onConflict();
          setFailure(error);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        <p className="text-sm text-(--cds-text-secondary)">코드 배포 없이 해결하거나 종료할 때 씁니다. 근거는 내부 메모로, 고객 안내는 공개 답변으로 남습니다.</p>
        {errorText ? <InlineNotification kind="error" lowContrast hideCloseButton title={errorText} role="alert" /> : null}
        <Select id="disposition-reason" labelText="사유" helperText={HELP[reason]} value={reason} onChange={(e) => setReason(e.target.value)}>
          <SelectItemGroup label={working ? "해결형 (해결로 바꿈)" : "해결형 (처리 중·답변 대기에서만)"}>
            {RESOLVING.map((code) => (
              <SelectItem key={code} value={code} text={DISPOSITION_NAMES[code]} disabled={!working} />
            ))}
          </SelectItemGroup>
          <SelectItemGroup label="종료형 (종료함)">
            {CLOSING.map((code) => (
              <SelectItem key={code} value={code} text={DISPOSITION_NAMES[code]} />
            ))}
          </SelectItemGroup>
        </Select>
        {resolving && !ticket.assignee ? <p className="text-sm text-app-danger">해결형 처분은 담당자가 정해져 있어야 합니다.</p> : null}
        <TextArea
          id="disposition-evidence"
          labelText="근거 (내부 메모)"
          helperText="확인한 버전, 바꾼 설정, 재현 시도처럼 판단한 근거를 적어 주세요. 직원에게만 보입니다."
          rows={4}
          maxCount={2000}
          enableCounter
          value={evidence}
          invalid={!!code("evidence")}
          invalidText="근거를 적어 주세요."
          onChange={(e) => setEvidence(e.target.value)}
        />
        {silent ? (
          <p className="text-sm text-(--cds-text-secondary)">무효 접수는 고객에게 안내하지 않고 알림도 보내지 않습니다.</p>
        ) : (
          <TextArea
            id="disposition-message"
            labelText="고객 안내 (공개 답변)"
            helperText={resolving ? "해결 안내로 요청자에게 보내고, 요청자가 확인하면 종료됩니다." : "종료 안내로 요청자에게 보냅니다."}
            rows={4}
            maxCount={20000}
            value={message}
            invalid={!!code("customerMessage")}
            invalidText="고객 안내를 적어 주세요."
            onChange={(e) => setMessage(e.target.value)}
          />
        )}
      </Stack>
    </Modal>
  );
}
