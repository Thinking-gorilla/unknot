"use client"; // 오류 경계는 클라이언트 컴포넌트여야 한다.

import { RouteError } from "@/components/route-error";

/** 로그인한 화면의 본문에서 난 오류. 메뉴와 위쪽 틀((app)/layout)은 그대로 남는다. */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} />;
}
