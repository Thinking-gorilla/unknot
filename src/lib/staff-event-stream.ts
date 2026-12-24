"use client";

import { useEffect } from "react";

const EVENTS = ["change", "ticket-intake"] as const;
type StaffEvent = (typeof EVENTS)[number];
const STREAM_PATH = "/api/v1/direct-messages/stream";
const RETRY_MIN_MS = 3_000;
const RETRY_MAX_MS = 60_000;
const FALLBACK_MS = 15_000;

const listeners: Record<StaffEvent, Set<() => void>> = { change: new Set(), "ticket-intake": new Set() };
let source: EventSource | null = null;
const refreshTimers = new Map<StaffEvent, ReturnType<typeof setTimeout>>();
let fallback: ReturnType<typeof setInterval> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = RETRY_MIN_MS;
/** 연결이 한 번 끊겼다. 다시 이어지면 그 사이 놓친 신호를 메우려고 모두 다시 읽는다. */
let dropped = false;

const listening = () => EVENTS.some((event) => listeners[event].size > 0);

function refresh(kind: StaffEvent) {
  if (refreshTimers.has(kind) || !listeners[kind].size) return;
  refreshTimers.set(kind, setTimeout(() => {
    refreshTimers.delete(kind);
    for (const listen of listeners[kind]) listen();
  }, 80));
}

/**
 * 다음 재연결 대기 시간. 실패가 이어지면 두 배씩 늘려 상한에서 멈춘다(서버가 내려가 있을 때 몰아치지 않는다).
 * 화면과 떼어 시험할 수 있게 값만 계산한다.
 */
export function nextRetryDelay(current: number, min = RETRY_MIN_MS, max = RETRY_MAX_MS) {
  return Math.min(max, Math.max(min, current * 2));
}

function scheduleReconnect() {
  if (retryTimer !== undefined || !listening()) return;
  const wait = retryDelay;
  retryDelay = nextRetryDelay(retryDelay);
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    // 가려진 탭에서는 다시 잇지 않는다. 다시 보이면 바로 잇는다(onVisible).
    if (document.visibilityState === "visible") connect();
  }, wait);
}

function connect() {
  if (typeof EventSource === "undefined" || !listening()) return;
  source?.close();
  const next = new EventSource(STREAM_PATH);
  source = next;
  for (const event of EVENTS) next.addEventListener(event, () => refresh(event));
  next.addEventListener("open", () => {
    if (source !== next) return;
    retryDelay = RETRY_MIN_MS;
    if (dropped) {
      dropped = false;
      EVENTS.forEach(refresh);
    }
  });
  next.addEventListener("error", () => {
    if (source !== next) return;
    dropped = true;
    // 브라우저는 네트워크 끊김에는 스스로 다시 잇지만, 서버가 오류로 답하면(재배포, 프록시 502, 세션 확인 실패)
    // 연결을 닫고 다시 시도하지 않는다. 닫힌 연결은 여기서 새로 만든다.
    if (next.readyState === EventSource.CLOSED) scheduleReconnect();
  });
}

function onVisible() {
  if (document.visibilityState !== "visible") return;
  EVENTS.forEach(refresh);
  if (source && source.readyState === EventSource.CLOSED) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    connect();
  }
}

/** 직원 화면 하나에서 DM과 티켓 접수 신호를 같은 연결로 받는다. */
export function useStaffEventStream(enabled: boolean, kind: StaffEvent, reload: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const first = !listening();
    listeners[kind].add(reload);
    if (first) {
      retryDelay = RETRY_MIN_MS;
      dropped = false;
      connect();
      // 연결이 열려 있지 않은 동안에는 보이는 탭에서 주기적으로 다시 읽어 메운다.
      fallback = setInterval(() => {
        if (source?.readyState !== 1 && document.visibilityState === "visible") EVENTS.forEach(refresh);
      }, FALLBACK_MS);
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      listeners[kind].delete(reload);
      if (listening()) return;
      source?.close();
      source = null;
      clearInterval(fallback);
      clearTimeout(retryTimer);
      retryTimer = undefined;
      for (const timer of refreshTimers.values()) clearTimeout(timer);
      refreshTimers.clear();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, kind, reload]);
}
