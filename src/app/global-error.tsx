"use client"; // 오류 경계는 클라이언트 컴포넌트여야 한다.

import { Button } from "@carbon/react";
import { useEffect } from "react";
// 이 화면은 루트 틀(layout.tsx)을 대신한다. 틀이 싣던 전역 스타일을 여기서 다시 싣는다.
import "./carbon.scss";
import "./globals.css";

/**
 * 루트 틀 자체에서 난 오류. html 과 body 를 직접 그린다.
 * 틀이 없으니 글꼴 변수와 화면 모드 설정은 닿지 않는다(시스템 글꼴, 운영체제의 밝기 설정을 따른다).
 * CSP(src/proxy.ts) 때문에 인라인 스크립트는 쓰지 않는다.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <html lang="ko">
      <body>
        <main className="flex min-h-dvh items-center justify-center bg-app-surface-muted px-4 py-12">
          <div className="w-full max-w-md bg-app-surface p-8">
            <h1 className="text-2xl font-semibold">화면을 표시하지 못했습니다.</h1>
            <p className="mt-3 text-sm">잠시 뒤 다시 시도해 주세요. 계속되면 관리자에게 알려 주세요.</p>
            {digest ? <p className="mt-2 font-mono text-xs">오류 식별값 {digest}</p> : null}
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <Button size="md" onClick={() => retry()}>
                다시 시도
              </Button>
              {/* 틀이 깨진 상태라 화면 전체를 새로 불러온다. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- 루트 틀이 깨졌을 때는 전체를 다시 불러와야 한다 */}
              <a className="cds--link" href="/">
                처음 화면으로
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
