"use client";

import { useEffect, useState } from "react";
import type { UploadLimits } from "@/components/attachments";
import { api } from "@/lib/api";

export type Named = { id: string; name: string };
export type StaffOptions = {
  teams: (Named & { memberIds: string[] })[];
  people: (Named & { role: string })[];
  projects: (Named & { cycle: { id: string; number: number } | null })[];
};
/** GET /ticket-options. 담당자 화면 세션이면 staff 선택지(API 명세 13.3)가 함께 온다. */
export type TicketOptionsView = {
  types: string[];
  subtypes: { code: string; name: string }[];
  customers: Named[];
  limits: UploadLimits;
  staff?: StaffOptions;
};

const EMPTY_STAFF: StaffOptions = { teams: [], people: [], projects: [] };

const EMPTY_OPTIONS: TicketOptionsView = { types: [], subtypes: [], customers: [], limits: { maxAttachments: 5, maxFileBytes: 10 * 1024 * 1024, contentTypes: [] } };

// 선택지는 여러 화면과 조각이 같이 쓴다. 화면을 옮길 때마다 다시 읽지 않도록 잠깐 기억해 둔다.
// 로그인·로그아웃은 화면을 새로 불러오므로(navigate.ts) 다른 사람의 선택지가 남지 않는다.
const FRESH_MS = 60_000;
let cached: { value: TicketOptionsView; at: number } | null = null;
let pending: Promise<TicketOptionsView> | null = null;

/**
 * GET /ticket-options. 최근에 읽은 값이 있으면 그것을 주고, 같은 때의 요청은 하나로 합친다.
 * 실패는 기억하지 않는다(다음 화면에서 다시 읽는다).
 */
export function readTicketOptions(): Promise<TicketOptionsView> {
  if (cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.value);
  pending ??= api<TicketOptionsView>("GET", "/ticket-options")
    .then((value) => {
      cached = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** 팀·프로젝트·고객사·유형처럼 선택지에 들어가는 것을 바꿨으면 부른다. 다음 화면이 새로 읽는다. */
export function invalidateTicketOptions() {
  cached = null;
}

/** 선택지를 읽는다. 실패하면 빈 선택지로 둔다(화면은 계속 쓸 수 있다). */
export function useTicketOptions() {
  const [options, setOptions] = useState<TicketOptionsView | null>(null);
  useEffect(() => {
    let active = true;
    readTicketOptions().then(
      (value) => active && setOptions(value),
      () => active && setOptions(EMPTY_OPTIONS),
    );
    return () => {
      active = false;
    };
  }, []);
  return { options, staff: options?.staff ?? EMPTY_STAFF };
}
