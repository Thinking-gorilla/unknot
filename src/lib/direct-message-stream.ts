"use client";

import { useEffect } from "react";

const listeners = new Set<() => void>();
let source: EventSource | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let fallback: ReturnType<typeof setInterval> | undefined;

function refresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    for (const listen of listeners) listen();
  }, 80);
}

function refreshOnFocus() {
  if (document.visibilityState === "visible") refresh();
}

/** Share the DM stream between the inbox and the notification bell in this tab. */
export function useDirectMessageStream(enabled: boolean, reload: () => void) {
  useEffect(() => {
    if (!enabled) return;
    listeners.add(reload);
    if (listeners.size === 1) {
      if (typeof EventSource !== "undefined") {
        source = new EventSource("/api/v1/direct-messages/stream");
        source.addEventListener("change", refresh);
      }
      fallback = setInterval(() => {
        if (document.visibilityState === "visible" && source?.readyState !== 1) refresh();
      }, 15_000);
      document.addEventListener("visibilitychange", refreshOnFocus);
    }
    return () => {
      listeners.delete(reload);
      if (listeners.size) return;
      source?.close();
      source = null;
      clearInterval(fallback);
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [enabled, reload]);
}
