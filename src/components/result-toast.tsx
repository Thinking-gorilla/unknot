"use client";

import { ToastNotification } from "@carbon/react";

export type ResultNotice = { kind: "success" | "error" | "warning"; text: string };

export function ResultToast({ notice, onDismiss, className = "fixed bottom-4 right-4 z-[10000] max-w-md" }: {
  notice: ResultNotice | null;
  onDismiss(): void;
  className?: string;
}) {
  if (!notice) return null;
  return (
    <div className={className}>
      <ToastNotification
        key={notice.text}
        className="max-w-full"
        kind={notice.kind}
        lowContrast
        title={notice.text}
        aria-label="알림 닫기"
        role={notice.kind === "error" ? "alert" : "status"}
        timeout={notice.kind === "success" ? 4000 : 0}
        onClose={() => { onDismiss(); return false; }}
      />
    </div>
  );
}
