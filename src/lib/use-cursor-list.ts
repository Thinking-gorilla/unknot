"use client";

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { failureText } from "@/lib/api";
import { createCursorList, emptyCursorList, type CursorFetch, type CursorListState } from "@/lib/cursor-list";

const SERVER_STATE: CursorListState<never> = emptyCursorList<never>();

/**
 * 커서 목록을 읽는다. `key` 가 바뀌면 처음부터 다시 읽고, 그 전에 보낸 요청의 응답은 버린다.
 *
 * - `key`: 목록 조건을 한 줄로 만든 값(예: 질의 문자열). 이 값이 같으면 다시 읽지 않는다.
 * - `fetchPage`: 지금 조건으로 한 장을 읽는 함수. 매 렌더의 최신 함수를 쓴다.
 * - `reload()`: 같은 조건으로 첫 장부터 다시 읽는다(보이던 항목은 새 응답이 올 때까지 둔다).
 */
export function useCursorList<T extends { id: string }>(key: string, fetchPage: CursorFetch<T>) {
  const list = useMemo(() => createCursorList<T>(), []);
  const fetchRef = useRef(fetchPage);
  useEffect(() => {
    fetchRef.current = fetchPage;
  });
  const state = useSyncExternalStore(list.subscribe, list.getState, (): CursorListState<T> => SERVER_STATE);

  useEffect(() => {
    // 조건이 바뀌면 보이던 항목을 비운다. 새 조건을 읽지 못했을 때 앞 조건의 항목과 커서가 남지 않는다.
    void list.reset((cursor) => fetchRef.current(cursor), false);
  }, [list, key]);
  // 화면이 사라진 뒤 돌아온 응답은 쓰지 않는다.
  useEffect(() => () => list.dispose(), [list]);

  const more = useCallback(() => list.more((cursor) => fetchRef.current(cursor)), [list]);
  const patch = useCallback((change: (items: T[]) => T[]) => list.patch(change), [list]);
  const reload = useCallback(() => list.reset((cursor) => fetchRef.current(cursor)), [list]);

  return {
    items: state.items,
    nextCursor: state.nextCursor,
    loading: state.loading,
    loadingMore: state.loadingMore,
    loaded: state.loaded,
    error: state.failure ? failureText(state.failure) : "",
    more,
    reload,
    patch,
  };
}
