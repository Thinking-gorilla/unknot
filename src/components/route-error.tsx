"use client";

import { Button, InlineNotification } from "@carbon/react";
import Link from "next/link";
import { useEffect } from "react";

/**
 * 화면을 그리다 오류가 났을 때 그 자리에 보여 주는 안내(error.tsx 가 쓴다).
 * 메뉴와 위쪽 틀은 그대로 두고 본문만 바꾼다. 오류 내용은 화면에 그대로 싣지 않고 콘솔에만 남긴다
 * (서버에서 난 오류는 운영에서 식별값만 온다. 그 값은 서버 로그와 맞춰 볼 수 있게 보여 준다).
 */
export function RouteError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <div className="max-w-2xl py-6">
      <InlineNotification
        kind="error"
        lowContrast
        hideCloseButton
        role="alert"
        title="화면을 표시하지 못했습니다."
        subtitle="잠시 뒤 다시 시도해 주세요. 계속되면 관리자에게 알려 주세요."
      />
      {digest ? <p className="mt-2 font-mono text-xs text-(--cds-text-helper)">오류 식별값 {digest}</p> : null}
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Button size="md" onClick={() => retry()}>
          다시 시도
        </Button>
        <Link className="cds--link" href="/">
          처음 화면으로
        </Link>
      </div>
    </div>
  );
}
