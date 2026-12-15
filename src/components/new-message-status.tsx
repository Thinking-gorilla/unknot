"use client";

import { useState } from "react";

type Message = { id: string; createdAt: string; own?: boolean };
type Snapshot = {
  items: readonly Message[] | undefined;
  notice?: { id: string; count: number };
};

export function NewMessageStatus({ items, label }: { items?: readonly Message[]; label: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ items });
  if (snapshot.items !== items) {
    let notice = snapshot.notice;
    const previous = snapshot.items;
    if (previous && items && previous[0]?.id !== items[0]?.id) {
      const known = new Set(previous.map(({ id }) => id));
      const firstKnown = items.findIndex(({ id }) => known.has(id));
      const additions = firstKnown < 0
        ? items.filter(({ createdAt }) => !previous[0] || createdAt > previous[0].createdAt)
        : items.slice(0, firstKnown);
      const incoming = additions.filter(({ own }) => !own);
      if (incoming.length) notice = { id: incoming[0].id, count: incoming.length };
    }
    setSnapshot({ items, notice });
  }

  return (
    <div className="sr-only" role="status">
      {snapshot.notice && <span key={snapshot.notice.id}>{label} {snapshot.notice.count}개가 도착했습니다.</span>}
    </div>
  );
}
