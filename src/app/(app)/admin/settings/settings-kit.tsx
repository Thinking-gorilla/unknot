"use client";

import { InlineNotification } from "@carbon/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiFailure, failureText, fieldText } from "@/lib/api";

// 운영 설정 탭들이 같이 쓰는 훅과 조각.

export type Named = { id: string; name: string };
export type Guard = <T>(action: () => Promise<T>) => Promise<T>;
export type List<T> = { items: T[]; nextCursor?: string | null };

/** 목록 하나를 읽고 다시 읽는 공통 훅. */
export function useList<T>(path: string) {
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState("");
  const reload = useCallback(() => api<List<T>>("GET", path).then((page) => setItems(page.items), (failure) => setError(failureText(failure))), [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { items, error, reload };
}

/** 저장 동작의 결과를 한 줄로 보여 주는 공통 훅. */
export function useAction() {
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>, done?: string) => {
    setNote(null);
    setFailure(null);
    try {
      await action();
      if (done) setNote({ kind: "success", text: done });
      return true;
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "REAUTH_CANCELLED") return false;
      if (error instanceof ApiFailure) setFailure(error);
      const fields = error instanceof ApiFailure ? error.fields.map((field) => `${field.field}: ${fieldText(field.code)}`).join(" ") : "";
      setNote({ kind: "error", text: `${failureText(error)}${fields ? ` (${fields})` : ""}` });
      return false;
    }
  }, []);
  const banner = note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null;
  return { run, banner, failure };
}

export const Toolbar = ({ children }: { children: ReactNode }) => <div className="mb-4 flex flex-wrap items-end gap-4">{children}</div>;
export const Empty = ({ text }: { text: string }) => <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">{text}</p>;

/** 고를 수 있는 시간대. 브라우저가 목록을 주지 않으면 자주 쓰는 것만. */
export function timeZones(current: string) {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const list = intl.supportedValuesOf?.("timeZone") ?? ["Asia/Seoul", "Asia/Tokyo", "UTC", "America/Los_Angeles", "America/New_York", "Europe/London"];
  return list.includes(current) ? list : [current, ...list];
}

