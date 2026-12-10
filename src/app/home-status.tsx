"use client";

import { InlineNotification } from "@carbon/react";

/** Carbon 컴포넌트가 Tailwind 배치 안에서 동작하는지 보여 주는 자리. M1 화면이 생기면 지운다. */
export function HomeStatus() {
  return (
    <InlineNotification
      kind="info"
      lowContrast
      hideCloseButton
      title="개발 기반(M0)"
      subtitle="로그인과 접수 화면은 M1에서 추가됩니다."
      className="max-w-none"
    />
  );
}
