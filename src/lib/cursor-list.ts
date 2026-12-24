/**
 * 커서로 이어 읽는 목록의 상태. 화면(React)과 떼어 두어 순서 뒤바뀜을 따로 시험한다.
 *
 * 지키는 것:
 * - 조건을 바꿔 다시 읽기 시작하면, 그 전에 보낸 요청의 응답은 버린다(늦게 온 옛 응답이 새 목록을 덮지 않는다).
 * - "더 보기"는 한 번에 하나만 보낸다. 같은 장을 두 번 붙이지 않는다.
 * - 같은 id 는 한 번만 둔다(이어 읽는 사이에 새 항목이 끼어들어 장이 밀려도 겹치지 않는다).
 */
export type CursorPage<T> = { items: T[]; nextCursor: string | null };
export type CursorFetch<T> = (cursor: string | null) => Promise<CursorPage<T>>;

export type CursorListState<T> = {
  items: T[];
  nextCursor: string | null;
  /** 첫 장을 읽는 중(처음 열었거나 조건이 바뀌었다). */
  loading: boolean;
  /** 다음 장을 읽는 중. */
  loadingMore: boolean;
  /** 지금 조건으로 첫 장을 한 번이라도 읽었는가. 빈 목록 안내는 이 뒤에만 보인다. */
  loaded: boolean;
  /** 마지막 읽기의 실패. 성공하면 null. */
  failure: unknown;
};

export function emptyCursorList<T>(): CursorListState<T> {
  return { items: [], nextCursor: null, loading: true, loadingMore: false, loaded: false, failure: null };
}

/** 뒤에 붙이되 이미 있는 id 는 건너뛴다. */
export function appendUnique<T extends { id: string }>(before: T[], added: T[]): T[] {
  const seen = new Set(before.map((item) => item.id));
  const out = [...before];
  for (const item of added) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/** 주소에 커서를 붙인다. 이미 질의가 있으면 뒤에 잇는다. */
export function withCursor(path: string, cursor: string | null) {
  if (!cursor) return path;
  return `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
}

/**
 * 고르기 목록처럼 전부 있어야 하는 목록을 끝까지 읽는다.
 * 장 수에 한도를 두어 끝없이 읽지 않는다. 한도에서 멈추면 남은 커서를 그대로 돌려준다.
 */
export async function readAllPages<T>(fetchPage: CursorFetch<T>, maxPages = 20): Promise<CursorPage<T>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const next: CursorPage<T> = await fetchPage(cursor);
    items.push(...next.items);
    cursor = next.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: cursor };
}

export type CursorList<T> = {
  getState: () => CursorListState<T>;
  subscribe: (listener: () => void) => () => void;
  /** 처음부터 다시 읽는다. keep 이 false 면 보이던 항목을 먼저 비운다. */
  reset: (fetchPage: CursorFetch<T>, keep?: boolean) => Promise<void>;
  /** 다음 장을 읽는다. 읽는 중이거나 다음 장이 없으면 아무것도 하지 않는다. */
  more: (fetchPage: CursorFetch<T>) => Promise<void>;
  /** 읽어 둔 항목을 그 자리에서 고친다(한 건을 바꾼 뒤 목록 전체를 다시 읽지 않을 때). */
  patch: (change: (items: T[]) => T[]) => void;
  /** 화면이 사라졌다. 돌아오는 응답을 모두 버린다. */
  dispose: () => void;
};

export function createCursorList<T extends { id: string }>(): CursorList<T> {
  let state = emptyCursorList<T>();
  // 조건이 바뀔 때마다 올린다. 응답은 보낼 때의 값과 같을 때만 쓴다.
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (next: CursorListState<T>) => {
    state = next;
    for (const listener of listeners) listener();
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async reset(fetchPage, keep = true) {
      const mine = ++generation;
      set({ ...(keep ? state : emptyCursorList<T>()), loading: true, loadingMore: false, failure: null });
      try {
        const page = await fetchPage(null);
        if (mine !== generation) return;
        set({ items: appendUnique([], page.items), nextCursor: page.nextCursor, loading: false, loadingMore: false, loaded: true, failure: null });
      } catch (failure) {
        if (mine !== generation) return;
        set({ ...state, loading: false, loadingMore: false, failure });
      }
    },
    async more(fetchPage) {
      const cursor = state.nextCursor;
      if (!cursor || state.loading || state.loadingMore) return;
      const mine = generation;
      set({ ...state, loadingMore: true, failure: null });
      try {
        const page = await fetchPage(cursor);
        if (mine !== generation || state.nextCursor !== cursor) return;
        set({ ...state, items: appendUnique(state.items, page.items), nextCursor: page.nextCursor, loadingMore: false, failure: null });
      } catch (failure) {
        if (mine !== generation) return;
        set({ ...state, loadingMore: false, failure });
      }
    },
    patch(change) {
      set({ ...state, items: change(state.items) });
    },
    dispose() {
      generation += 1;
    },
  };
}
