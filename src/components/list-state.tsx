"use client";

import { Button, InlineNotification, SkeletonText } from "@carbon/react";

/** 목록을 처음 읽는 동안의 자리. 빈 목록 안내와 헷갈리지 않게 따로 둔다. */
export function ListLoading({ lines = 3 }: { lines?: number }) {
  return (
    <div role="status" aria-label="불러오는 중" className="py-2">
      <SkeletonText paragraph lineCount={lines} />
    </div>
  );
}

/** 읽지 못했을 때. 다시 시도를 함께 준다. */
export function LoadError({ text, onRetry, className }: { text: string; onRetry?: () => void; className?: string }) {
  return (
    <div className={className}>
      <InlineNotification kind="error" lowContrast hideCloseButton title={text} role="alert" />
      {onRetry ? (
        <Button className="mt-2" kind="tertiary" size="sm" onClick={onRetry}>
          다시 시도
        </Button>
      ) : null}
    </div>
  );
}
