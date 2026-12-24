"use client";

import { Stack } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState, type ReactNode } from "react";
import { type BaseDetail } from "@/components/ticket-detail";
import { MISSING_NAMES } from "@/lib/api";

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
export type DevTicket = BaseDetail & { development: Development; project: { id: string; name: string } | null };
export type Run = (action: () => Promise<void>, done?: string) => Promise<boolean>;

/** 해결에 빠진 조건(코드·상태 정의서 11.1). 서버의 missing 과 같은 규칙. */
export const missingOf = (ready: { qa: boolean; deploy: boolean }) => (ready.deploy ? [] : ready.qa ? ["deploy"] : ["qa", "deploy"]);
export const missingText = (missing: string[]) => missing.map((code) => MISSING_NAMES[code] ?? code).join(", ");

/** 이관이 진행 중이라 화면을 자주 다시 읽어야 하는지. */
export const transferMoving = (status?: string | null) => status === "queued" || status === "in_progress";

export const ExternalLink = ({ href, children }: { href: string | null; children: ReactNode }) =>
  href ? (
    <a className="cds--link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

/** 바꾸는 창 하나의 틀. 실패해도 입력은 남긴다. */
export function FormModal(props: { heading: string; submitText: string; danger?: boolean; disabled?: boolean; size?: "sm" | "md" | "lg"; onClose(): void; onSubmit(): Promise<boolean>; children: ReactNode }) {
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
export function FactGrid({ items }: { items: [string, ReactNode][] }) {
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
