"use client";

import { useEffect, useRef } from "react";

/**
 * 탭이 다시 보이게 되면 부른다(다른 탭·창에 갔다 돌아왔을 때).
 * 그 사이 바뀐 내용을 다시 읽는 데 쓴다. 처음 열 때는 부르지 않는다.
 */
export function useVisible(onVisible: () => void) {
  const latest = useRef(onVisible);
  useEffect(() => {
    latest.current = onVisible;
  });
  useEffect(() => {
    const changed = () => {
      if (document.visibilityState === "visible") latest.current();
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
}

/**
 * 탭이 보이는 동안만 일정 간격으로 부른다. 가려진 탭에서는 쉬고, 다시 보이면 바로 한 번 부른 뒤 잇는다.
 * `ms` 가 null 이면 돌지 않는다.
 */
export function usePolling(tick: () => void, ms: number | null) {
  const latest = useRef(tick);
  useEffect(() => {
    latest.current = tick;
  });
  useEffect(() => {
    if (ms === null) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) timer = setInterval(() => latest.current(), ms);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const changed = () => {
      if (document.visibilityState === "visible") {
        latest.current();
        start();
      } else stop();
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", changed);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", changed);
    };
  }, [ms]);
}
