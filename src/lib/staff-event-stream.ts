"use client";

import { useEffect } from "react";

const EVENTS = ["change", "ticket-intake"] as const;
type StaffEvent = (typeof EVENTS)[number];
const listeners: Record<StaffEvent, Set<() => void>> = { change: new Set(), "ticket-intake": new Set() };
let source: EventSource | null = null;
const refreshTimers = new Map<StaffEvent, ReturnType<typeof setTimeout>>();
let fallback: ReturnType<typeof setInterval> | undefined;

function refresh(kind: StaffEvent) {
  if (refreshTimers.has(kind) || !listeners[kind].size) return;
  refreshTimers.set(kind, setTimeout(() => {
    refreshTimers.delete(kind);
    for (const listen of listeners[kind]) listen();
  }, 80));
}

function refreshOnFocus() {
  if (document.visibilityState === "visible") EVENTS.forEach(refresh);
}

/** 직원 화면 하나에서 DM과 티켓 접수 신호를 같은 연결로 받는다. */
export function useStaffEventStream(enabled: boolean, kind: StaffEvent, reload: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const first = EVENTS.every((event) => !listeners[event].size);
    listeners[kind].add(reload);
    if (first) {
      if (typeof EventSource !== "undefined") {
        source = new EventSource("/api/v1/direct-messages/stream");
        for (const event of EVENTS) source.addEventListener(event, () => refresh(event));
      }
      fallback = setInterval(() => {
        if (source?.readyState !== 1) refreshOnFocus();
      }, 15_000);
      document.addEventListener("visibilitychange", refreshOnFocus);
    }
    return () => {
      listeners[kind].delete(reload);
      if (EVENTS.some((event) => listeners[event].size)) return;
      source?.close();
      source = null;
      clearInterval(fallback);
      for (const timer of refreshTimers.values()) clearTimeout(timer);
      refreshTimers.clear();
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [enabled, kind, reload]);
}
