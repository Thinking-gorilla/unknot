"use client";

import { Button, InlineNotification } from "@carbon/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ListLoading, LoadError } from "@/components/list-state";
import { api, ApiFailure, failureText, fieldText } from "@/lib/api";
import { invalidateTicketOptions } from "@/lib/options";
import { createCursorList, emptyCursorList, readAllPages, withCursor, type CursorListState, type CursorPage } from "@/lib/cursor-list";

// 운영 설정 탭들이 같이 쓰는 훅과 조각.

export type Named = { id: string; name: string };
export type Guard = <T>(action: () => Promise<T>) => Promise<T>;
export type List<T> = { items: T[]; nextCursor?: string | null };

const SERVER_LIST: CursorListState<never> = emptyCursorList<never>();

/**
 * 목록을 읽고 다시 읽는 공통 훅.
 *
 * - 기본은 끝까지 읽는다(고객사·팀·직원처럼 고르기에 쓰는 목록은 일부만 있으면 안 된다).
 *   주소를 여러 개 주면 차례로 읽어 잇는다.
 * - `paged` 면 한 장만 읽고 `more()` 로 이어 읽는다(기록처럼 계속 쌓이는 목록).
 * - `loading`/`loaded`/`error` 로 읽는 중, 읽음, 실패를 가른다. 빈 목록 안내는 `loaded` 뒤에만 보인다.
 */
export function useList<T extends { id: string }>(path: string | readonly string[], options: { paged?: boolean } = {}) {
  const paged = options.paged ?? false;
  const key = typeof path === "string" ? path : path.join("\n");
  const list = useMemo(() => createCursorList<T>(), []);
  const state = useSyncExternalStore(list.subscribe, list.getState, (): CursorListState<T> => SERVER_LIST);

  const fetchPage = useCallback(
    async (cursor: string | null): Promise<CursorPage<T>> => {
      const paths = key.split("\n");
      const one = (target: string) => (after: string | null) =>
        api<List<T>>("GET", withCursor(target, after)).then((page) => ({ items: page.items, nextCursor: page.nextCursor ?? null }));
      if (paged) return one(paths[0]!)(cursor);
      // 끝까지 읽는다. 한도에서 멈춘 주소가 있으면 그 커서를 남겨 "더 보기"로 잇는다(주소가 하나일 때만).
      if (cursor) return one(paths[0]!)(cursor);
      const pages = await Promise.all(paths.map((target) => readAllPages(one(target))));
      return { items: pages.flatMap((page) => page.items), nextCursor: paths.length === 1 ? pages[0]!.nextCursor : null };
    },
    [key, paged],
  );
  const reload = useCallback(() => list.reset(fetchPage), [list, fetchPage]);
  const more = useCallback(() => list.more(fetchPage), [list, fetchPage]);
  useEffect(() => {
    // 주소(조건)가 바뀌면 보이던 항목을 비운다.
    void list.reset(fetchPage, false);
  }, [list, fetchPage]);
  useEffect(() => () => list.dispose(), [list]);

  return {
    items: state.items,
    error: state.failure ? failureText(state.failure) : "",
    loading: state.loading,
    loadingMore: state.loadingMore,
    loaded: state.loaded,
    hasMore: !!state.nextCursor,
    reload,
    more,
  };
}
export type ListView = Pick<ReturnType<typeof useList>, "error" | "loading" | "loadingMore" | "loaded" | "hasMore" | "reload" | "more"> & { items: unknown[] };

/**
 * 역할로 거른 사용자 목록. 서버에서 역할(과 상태)로 걸러 끝까지 읽는다.
 * 최근 100명만 읽고 화면에서 거르면 사용자가 많은 조직에서 직원이 빠진다.
 */
export function useUsersByRole<T extends { id: string }>(roles: readonly string[], activeOnly = false) {
  const key = roles.join(",");
  const paths = useMemo(() => key.split(",").map((role) => `/admin/users?limit=100&role=${role}${activeOnly ? "&status=active" : ""}`), [key, activeOnly]);
  return useList<T>(paths);
}

/** 목록 위에 두는 상태 줄: 읽는 중, 읽지 못함, 비어 있음. 읽은 뒤 항목이 있으면 아무것도 그리지 않는다. */
export function ListStatus({ list, empty }: { list: ListView; empty?: string }) {
  if (!list.loaded) return list.loading ? <ListLoading /> : <LoadError className="mb-4" text={list.error || "목록을 읽지 못했습니다."} onRetry={() => void list.reload()} />;
  return (
    <>
      {list.error ? <LoadError className="mb-4" text={list.error} onRetry={() => void list.reload()} /> : null}
      {empty && list.items.length === 0 && !list.error ? <Empty text={empty} /> : null}
    </>
  );
}

/** 목록 아래의 "더 보기". 다음 장이 없으면 그리지 않는다. */
export function ListMore({ list }: { list: ListView }) {
  if (!list.hasMore) return null;
  return (
    <div className="mt-4">
      <Button kind="tertiary" size="md" disabled={list.loading || list.loadingMore} onClick={() => void list.more()}>
        {list.loadingMore ? "불러오는 중…" : "더 보기"}
      </Button>
    </div>
  );
}

/**
 * 저장 동작의 결과를 한 줄로 보여 주는 공통 훅.
 * 한 번에 하나만 실행한다. 앞선 요청이 끝나기 전에 다시 누르면 버린다(같은 저장이 두 번 가지 않는다).
 * `busy` 로 버튼을 잠근다. `banner` 는 화면 위에, `problem` 은 열려 있는 창 안에 둔다.
 */
export function useAction() {
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(async (action: () => Promise<unknown>, done?: string) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setNote(null);
    setFailure(null);
    try {
      await action();
      // 팀·프로젝트·고객사·유형을 바꿨을 수 있다. 티켓 화면의 선택지를 다음에 새로 읽게 한다.
      invalidateTicketOptions();
      if (done) setNote({ kind: "success", text: done });
      return true;
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "REAUTH_CANCELLED") return false;
      if (error instanceof ApiFailure) setFailure(error);
      const fields = error instanceof ApiFailure ? error.fields.map((field) => `${field.field}: ${fieldText(field.code)}`).join(" ") : "";
      setNote({ kind: "error", text: `${failureText(error)}${fields ? ` (${fields})` : ""}` });
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  const banner = note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null;
  // 창 안에는 실패만 보여 준다(앞선 동작의 성공 안내가 새로 연 창에 따라 들어오지 않게).
  const problem = note?.kind === "error" ? banner : null;
  return { run, banner, problem, failure, busy };
}

export const Toolbar = ({ children }: { children: ReactNode }) => <div className="mb-4 flex flex-wrap items-end gap-4">{children}</div>;
export const Empty = ({ text }: { text: string }) => <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">{text}</p>;

/** 고를 수 있는 시간대. 브라우저가 목록을 주지 않으면 자주 쓰는 것만. */
export function timeZones(current: string) {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const list = intl.supportedValuesOf?.("timeZone") ?? ["Asia/Seoul", "Asia/Tokyo", "UTC", "America/Los_Angeles", "America/New_York", "Europe/London"];
  return list.includes(current) ? list : [current, ...list];
}

