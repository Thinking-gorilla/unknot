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

/** 선택지를 한 번 읽는다. 실패하면 빈 선택지로 둔다(화면은 계속 쓸 수 있다). */
export function useTicketOptions() {
  const [options, setOptions] = useState<TicketOptionsView | null>(null);
  useEffect(() => {
    api<TicketOptionsView>("GET", "/ticket-options").then(setOptions, () =>
      setOptions({ types: [], subtypes: [], customers: [], limits: { maxAttachments: 5, maxFileBytes: 10 * 1024 * 1024, contentTypes: [] } }),
    );
  }, []);
  return { options, staff: options?.staff ?? EMPTY_STAFF };
}
