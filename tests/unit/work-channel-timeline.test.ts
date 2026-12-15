import { describe, expect, it, vi } from "vitest";
import { readWorkChannelTimeline, refreshWorkChannelHead } from "@/lib/work-channel-timeline";
import type { WorkChannelMessage } from "@/lib/work-channels";

function message(id: number): WorkChannelMessage {
  return {
    id: String(id), createdAt: new Date(id * 1000).toISOString(), body: String(id),
    author: null, event: null, pinnedAt: null, sourcePath: null, mentions: [],
    unread: false, unreadReplies: 0, acknowledged: false, acknowledgers: [], replyCount: 0,
  };
}

describe("work channel timeline refresh", () => {
  it("keeps the initial view one page long", async () => {
    const page = { items: [message(4), message(3)], nextCursor: "older" };
    const readPage = vi.fn().mockResolvedValue(page);

    await expect(readWorkChannelTimeline(readPage, 2)).resolves.toEqual(page);
    expect(readPage).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("loads newly arrived messages and retains previously expanded history", async () => {
    const history = { items: [5, 4, 3, 2].map(message), nextCursor: "before-2" };
    const readPage = vi.fn()
      .mockResolvedValueOnce({ items: [6, 5, 4, 3].map(message), nextCursor: "before-3" })
      .mockResolvedValueOnce({ items: [message(2)], nextCursor: "before-2" });

    const result = await readWorkChannelTimeline(readPage, 2, history);
    expect(result).toEqual({ items: [6, 5, 4, 3, 2].map(message), nextCursor: "before-2" });
    expect(readPage.mock.calls).toEqual([[4], [1, "before-3"]]);
  });

  it("drops messages that no longer match the filter", async () => {
    const history = { items: [6, 5, 4, 3].map(message), nextCursor: "before-3" };
    const page = { items: [6, 5, 4, 2].map(message), nextCursor: "before-2" };
    const readPage = vi.fn().mockResolvedValue(page);

    await expect(readWorkChannelTimeline(readPage, 2, history)).resolves.toEqual(page);
    expect(readPage).toHaveBeenCalledExactlyOnceWith(4);
  });
});

describe("periodic work channel timeline refresh", () => {
  it("makes one recent-page request with 500 historical messages expanded", async () => {
    const history = { items: Array.from({ length: 500 }, (_, index) => message(500 - index)), nextCursor: "before-1" };
    const head = { items: [message(501), ...history.items.slice(0, 19)], nextCursor: "before-482" };
    const readPage = vi.fn().mockResolvedValue(head);

    const result = await refreshWorkChannelHead(readPage, 20, history);
    expect(result).toEqual({ items: [message(501), ...history.items], nextCursor: "before-1" });
    expect(readPage).toHaveBeenCalledExactlyOnceWith(20);
  });

  it("fills a burst of new messages back to the cached history without skipping entries", async () => {
    const messages = Array.from({ length: 720 }, (_, index) => message(720 - index));
    const history = { items: messages.slice(120, 620), nextCursor: "620" };
    const readPage = vi.fn(async (limit: number, cursor?: string) => {
      const start = Number(cursor ?? 0);
      const end = start + limit;
      return { items: messages.slice(start, end), nextCursor: end < messages.length ? String(end) : null };
    });

    const result = await refreshWorkChannelHead(readPage, 20, history);
    expect(result).toEqual({ items: messages.slice(0, 620), nextCursor: "620" });
    expect(readPage.mock.calls).toEqual([[20], [100, "20"], [100, "120"]]);
  });

  it("replaces the recent window when filtered messages are removed", async () => {
    const history = { items: [6, 5, 4, 3, 2, 1].map(message), nextCursor: "before-1" };
    const page = { items: [6, 5, 2].map(message), nextCursor: "before-2" };
    const readPage = vi.fn().mockResolvedValue(page);

    await expect(refreshWorkChannelHead(readPage, 3, history)).resolves.toEqual({
      items: [6, 5, 2, 1].map(message),
      nextCursor: "before-1",
    });
    expect(readPage).toHaveBeenCalledExactlyOnceWith(3);
  });

  it("uses the message ID for overlapping rows with identical timestamps", async () => {
    const [newest, first, second, third] = [4, 3, 2, 1].map((id) => ({
      ...message(id), createdAt: new Date(0).toISOString(),
    }));
    const history = { items: [first, second, third], nextCursor: null };
    const readPage = vi.fn().mockResolvedValue({ items: [newest, first], nextCursor: "older" });

    await expect(refreshWorkChannelHead(readPage, 2, history)).resolves.toEqual({
      items: [newest, first, second, third],
      nextCursor: null,
    });
    expect(readPage).toHaveBeenCalledExactlyOnceWith(2);
  });
});
