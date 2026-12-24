"use client"; // 오류 경계는 클라이언트 컴포넌트여야 한다.

import { RouteError } from "@/components/route-error";

/** 로그인·공개 접수처럼 틀 밖 화면에서 난 오류. 로그인한 화면은 (app)/error.tsx 가 먼저 받는다. */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-app-surface-muted px-4 py-12">
      <div className="w-full max-w-2xl bg-app-surface p-8">
        <RouteError error={error} retry={retry} />
      </div>
    </main>
  );
}
