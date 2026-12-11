"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 메일 링크의 토큰을 주소의 "#" 뒤에서 읽고 주소에서 지운다.
 * "#" 뒤는 서버로 전송되지 않아 접근 로그와 Referer 에 남지 않는다.
 * undefined: 아직 읽는 중, null: 토큰 없음.
 */
export function useHashToken() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  // 주소에서 지운 뒤에는 다시 읽을 수 없으므로 처음 읽은 값을 붙잡아 둔다(개발 모드는 효과를 두 번 실행한다).
  const read = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (read.current === undefined) {
      read.current = new URLSearchParams(window.location.hash.slice(1)).get("token") || null;
      if (read.current) window.history.replaceState(null, "", window.location.pathname);
    }
    setToken(read.current);
  }, []);
  return token;
}
