"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

/** GET /auth/session 가운데 화면이 쓰는 부분. */
export type SessionView = {
  user: { id: string; role: string };
  scope: { allCustomers: boolean; customerIds: string[]; teamIds: string[] };
};

// 여러 조각이 같은 세션 정보를 따로 읽지 않게 잠깐 기억한다.
// 로그인·로그아웃은 화면을 새로 불러오므로(navigate.ts) 다른 사람의 값이 남지 않는다.
const FRESH_MS = 60_000;
let cached: { value: SessionView; at: number } | null = null;
let pending: Promise<SessionView> | null = null;

export function readSession(): Promise<SessionView> {
  if (cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.value);
  pending ??= api<SessionView>("GET", "/auth/session")
    .then((value) => {
      cached = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** 세션 정보. 읽는 중이거나 실패하면 null. */
export function useSession() {
  const [session, setSession] = useState<SessionView | null>(null);
  useEffect(() => {
    let active = true;
    readSession().then(
      (value) => active && setSession(value),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);
  return session;
}
