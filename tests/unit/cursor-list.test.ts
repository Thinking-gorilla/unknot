import { describe, expect, it } from "vitest";
import { appendUnique, createCursorList, readAllPages, withCursor, type CursorPage } from "@/lib/cursor-list";

type Row = { id: string };
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

/** 바깥에서 끝낼 수 있는 응답. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("appendUnique", () => {
  it("skips ids that are already listed", () => {
    expect(appendUnique(rows("a", "b"), rows("b", "c", "c"))).toEqual(rows("a", "b", "c"));
  });
});

describe("cursor list", () => {
  it("drops a slow first page that arrives after a newer one", async () => {
    const list = createCursorList<Row>();
    const slow = deferred<CursorPage<Row>>();
    const fast = deferred<CursorPage<Row>>();

    const first = list.reset(() => slow.promise);
    const second = list.reset(() => fast.promise);
    fast.resolve({ items: rows("new"), nextCursor: null });
    await second;
    slow.resolve({ items: rows("old"), nextCursor: "old-next" });
    await first;

    expect(list.getState()).toMatchObject({ items: rows("new"), nextCursor: null, loading: false, loaded: true });
  });

  it("drops a slow failure from an older condition", async () => {
    const list = createCursorList<Row>();
    const slow = deferred<CursorPage<Row>>();
    const first = list.reset(() => slow.promise);
    await list.reset(async () => ({ items: rows("a"), nextCursor: null }));
    slow.reject(new Error("late"));
    await first;

    expect(list.getState().failure).toBeNull();
    expect(list.getState().items).toEqual(rows("a"));
  });

  it("sends only one request when more is pressed twice", async () => {
    const list = createCursorList<Row>();
    await list.reset(async () => ({ items: rows("a", "b"), nextCursor: "c1" }));

    const page = deferred<CursorPage<Row>>();
    const cursors: (string | null)[] = [];
    const fetchPage = (cursor: string | null) => {
      cursors.push(cursor);
      return page.promise;
    };
    const one = list.more(fetchPage);
    const two = list.more(fetchPage);
    expect(list.getState().loadingMore).toBe(true);
    page.resolve({ items: rows("c", "d"), nextCursor: null });
    await Promise.all([one, two]);

    expect(cursors).toEqual(["c1"]);
    expect(list.getState()).toMatchObject({ items: rows("a", "b", "c", "d"), nextCursor: null, loadingMore: false });
  });

  it("does not append a next page that was asked for before the condition changed", async () => {
    const list = createCursorList<Row>();
    await list.reset(async () => ({ items: rows("a"), nextCursor: "c1" }));
    const stale = deferred<CursorPage<Row>>();
    const more = list.more(() => stale.promise);
    await list.reset(async () => ({ items: rows("x"), nextCursor: "c9" }));
    stale.resolve({ items: rows("b"), nextCursor: null });
    await more;

    expect(list.getState()).toMatchObject({ items: rows("x"), nextCursor: "c9", loadingMore: false });
  });

  it("keeps listed rows and the cursor when the next page fails", async () => {
    const list = createCursorList<Row>();
    await list.reset(async () => ({ items: rows("a"), nextCursor: "c1" }));
    const failure = new Error("offline");
    await list.more(async () => {
      throw failure;
    });

    expect(list.getState()).toMatchObject({ items: rows("a"), nextCursor: "c1", loadingMore: false, failure });
  });

  it("does not keep rows or the cursor of the old condition when the new one fails", async () => {
    const list = createCursorList<Row>();
    await list.reset(async () => ({ items: rows("a"), nextCursor: "c1" }));
    await list.reset(() => Promise.reject(new Error("down")), false);
    expect(list.getState()).toMatchObject({ items: [], nextCursor: null, loaded: false, loading: false });
    expect(list.getState().failure).toBeInstanceOf(Error);
  });

  it("keeps rows shown while reloading and reports the first load", async () => {
    const list = createCursorList<Row>();
    expect(list.getState()).toMatchObject({ loading: true, loaded: false });
    await list.reset(async () => ({ items: rows("a"), nextCursor: null }));
    const next = deferred<CursorPage<Row>>();
    const reload = list.reset(() => next.promise);
    expect(list.getState()).toMatchObject({ items: rows("a"), loading: true, loaded: true });
    next.resolve({ items: rows("b"), nextCursor: null });
    await reload;
    expect(list.getState().items).toEqual(rows("b"));
  });

  it("ignores responses after dispose", async () => {
    const list = createCursorList<Row>();
    const page = deferred<CursorPage<Row>>();
    const pending = list.reset(() => page.promise);
    list.dispose();
    page.resolve({ items: rows("a"), nextCursor: null });
    await pending;
    expect(list.getState().items).toEqual([]);
  });

  it("tells subscribers about each change", async () => {
    const list = createCursorList<Row>();
    let calls = 0;
    const stop = list.subscribe(() => {
      calls += 1;
    });
    await list.reset(async () => ({ items: rows("a"), nextCursor: null }));
    expect(calls).toBe(2);
    stop();
    await list.reset(async () => ({ items: rows("b"), nextCursor: null }));
    expect(calls).toBe(2);
  });
});

describe("readAllPages", () => {
  const pages: Record<string, CursorPage<Row>> = {
    first: { items: rows("a", "b"), nextCursor: "c1" },
    c1: { items: rows("c"), nextCursor: "c2" },
    c2: { items: rows("d"), nextCursor: null },
  };
  const fetchPage = async (cursor: string | null) => pages[cursor ?? "first"]!;

  it("follows cursors to the end", async () => {
    await expect(readAllPages(fetchPage)).resolves.toEqual({ items: rows("a", "b", "c", "d"), nextCursor: null });
  });

  it("stops at the page limit and keeps the cursor", async () => {
    await expect(readAllPages(fetchPage, 2)).resolves.toEqual({ items: rows("a", "b", "c"), nextCursor: "c2" });
  });
});

describe("withCursor", () => {
  it("adds the cursor after an existing query", () => {
    expect(withCursor("/admin/users?limit=100", "a b")).toBe("/admin/users?limit=100&cursor=a%20b");
    expect(withCursor("/admin/teams", "x")).toBe("/admin/teams?cursor=x");
    expect(withCursor("/admin/teams", null)).toBe("/admin/teams");
  });
});
