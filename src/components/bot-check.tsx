"use client";

import { useEffect, useRef } from "react";

type Turnstile = {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | null = null;
function loadTurnstile() {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")));
    script.onerror = () => {
      loading = null;
      reject(new Error("turnstile"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * 봇 방지 검증(Cloudflare Turnstile). 받은 값은 한 번만 쓸 수 있어서, 제출이 실패하면 round 를 올려 새 값을 받는다.
 * 사이트 키가 없는 개발 환경에서는 검증 없이 고정 값을 넘긴다(서버도 개발에서만 받는다).
 */
export function BotCheck({ siteKey, binding, round, onToken }: { siteKey: string | null; binding: string; round: number; onToken(token: string): void }) {
  const holder = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const report = useRef(onToken);
  useEffect(() => {
    report.current = onToken;
  });
  useEffect(() => {
    if (!siteKey) {
      report.current("no-bot-check");
      return;
    }
    let gone = false;
    void loadTurnstile().then(
      (turnstile) => {
        if (gone || !holder.current) return;
        widget.current = turnstile.render(holder.current, {
          sitekey: siteKey,
          cData: binding,
          language: "ko",
          callback: (token: string) => report.current(token),
          "expired-callback": () => report.current(""),
          "error-callback": () => report.current(""),
        });
      },
      () => undefined,
    );
    return () => {
      gone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey, binding]);
  useEffect(() => {
    if (round === 0) return;
    if (!siteKey) report.current("no-bot-check");
    else if (widget.current) {
      report.current("");
      window.turnstile?.reset(widget.current);
    }
  }, [round, siteKey]);
  if (!siteKey) return <p className="text-xs text-(--cds-text-helper)">봇 방지 검증이 설정되지 않은 개발 환경입니다.</p>;
  return <div ref={holder} />;
}
