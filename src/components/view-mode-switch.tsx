"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { api, failureText } from "@/lib/api";
import { PERSONAL_MENU, VIEW_MODES, type ViewMode } from "@/lib/view-mode";

const NAMES: Record<ViewMode, string> = { workspace: "워크스페이스", personal: "개인" };

/** 보기 모드 전환. 새 메뉴에 없는 화면에 있었으면 그 모드의 첫 화면으로 간다. stay 면 옮기지 않는다. */
export function ViewModeSwitch({ mode, stay = false }: { mode: ViewMode; stay?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function change(next: ViewMode) {
    if (busy || next === mode) return;
    setBusy(true);
    setError("");
    try {
      const { home } = await api<{ home: string }>("PUT", "/me/view-mode", { body: { mode: next } });
      const listed = next === "workspace" || PERSONAL_MENU.some((href) => pathname === href || pathname.startsWith(`${href}/`));
      if (!stay && !listed) router.push(home);
      // 메뉴와 프로젝트 목록은 서버가 그린다.
      router.refresh();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div role="group" aria-label="보기 모드" className="grid grid-cols-2 border border-(--cds-border-strong-01)">
        {VIEW_MODES.map((value) => (
          <button key={value} type="button" aria-pressed={value === mode} disabled={busy} onClick={() => void change(value)} className="app-view-mode">
            {NAMES[value]}
          </button>
        ))}
      </div>
      {error ? <p role="alert" className="mt-2 text-xs text-(--cds-text-error)">{error}</p> : null}
    </div>
  );
}
