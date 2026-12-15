import type { WorkChannelMessage } from "./work-channels";

export type WorkChannelTimeline = { items: WorkChannelMessage[]; nextCursor: string | null };
type ReadPage = (limit: number, cursor?: string) => Promise<WorkChannelTimeline>;
const MAX_PAGE_SIZE = 100;

export async function refreshWorkChannelHead(
  readPage: ReadPage,
  pageSize: number,
  history: WorkChannelTimeline,
): Promise<WorkChannelTimeline> {
  let page = await readPage(pageSize);
  if (!history.items.length || !page.nextCursor) return page;

  const items = page.items.slice();
  const cachedPositions = new Map(history.items.map(({ id }, index) => [id, index]));
  const cachedTimes = new Set(history.items.map(({ createdAt }) => createdAt));
  while (page.nextCursor) {
    const last = page.items.at(-1);
    if (!last) break;
    // A shared row gives an exact boundary even when several messages have the same timestamp.
    let suffixStart = cachedPositions.get(last.id);
    if (suffixStart !== undefined) {
      suffixStart += 1;
    } else if (last.createdAt < history.items[0].createdAt && !cachedTimes.has(last.createdAt)) {
      suffixStart = history.items.findIndex(({ createdAt }) => createdAt < last.createdAt);
    }
    if (suffixStart !== undefined) {
      if (suffixStart < 0 || suffixStart === history.items.length) break;
      return { items: [...items, ...history.items.slice(suffixStart)], nextCursor: history.nextCursor };
    }

    // Only fetch across the gap if new messages displaced the entire previously seen head.
    page = await readPage(MAX_PAGE_SIZE, page.nextCursor);
    items.push(...page.items);
  }

  return { items, nextCursor: page.nextCursor };
}

export async function readWorkChannelTimeline(
  readPage: ReadPage,
  pageSize: number,
  history?: WorkChannelTimeline,
): Promise<WorkChannelTimeline> {
  const oldest = history?.items.at(-1);
  const previousCount = history?.items.length ?? 0;
  let page = await readPage(Math.min(Math.max(previousCount, pageSize), MAX_PAGE_SIZE));
  const items = page.items.slice();
  const seen = new Set(items.map(({ id }) => id));
  const previousPositions = new Map(history?.items.map(({ id }, index) => [id, index]));
  const firstOverlap = items.findIndex(({ id }) => previousPositions.has(id));
  const expectedCount = firstOverlap < 0
    ? previousCount
    : previousCount + firstOverlap - previousPositions.get(items[firstOverlap].id)!;

  // Keep the previously visible history when new arrivals push it past the first page.
  // A strictly older timestamp also covers a boundary message that no longer matches the filter.
  while (oldest && page.nextCursor && !seen.has(oldest.id) && (page.items.at(-1)?.createdAt ?? "") >= oldest.createdAt) {
    const remaining = expectedCount - items.length;
    page = await readPage(remaining > 0 ? Math.min(remaining, MAX_PAGE_SIZE) : pageSize, page.nextCursor);
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }

  return { items, nextCursor: page.nextCursor };
}
