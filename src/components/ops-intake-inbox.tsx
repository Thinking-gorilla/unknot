"use client";

import { Button, InlineNotification, SkeletonText, Tag } from "@carbon/react";
import { useEffect, useState } from "react";
import { OpsTicketDetail } from "@/components/ops-ticket-detail";
import { ResultToast, type ResultNotice } from "@/components/result-toast";
import { api, dateTime, failureText, PRIORITY_NAMES, PRIORITY_TAGS } from "@/lib/api";

const QUEUES = [
  { label: "분류 대기", filter: "intake=pending&sort=oldest" },
  { label: "미배정", filter: "assignee=none&sort=oldest" },
  { label: "SLA 임박", filter: "sla=warning&sort=oldest" },
  { label: "요청자 답변 도착", filter: "intake=replied" },
] as const;

type Item = {
  id: string; number: string; title: string; priority: string; updatedAt: string;
  customer?: { name: string } | null; assignee?: { name: string } | null;
};
type Page = { items: Item[]; nextCursor: string | null };

export function OpsIntakeInbox() {
  const [queue, setQueue] = useState(0);
  return (
    <>
      <div aria-label="접수함 분류" className="mb-4 flex flex-wrap gap-2">
        {QUEUES.map(({ label }, index) => (
          <Button key={label} size="sm" kind={index === queue ? "primary" : "tertiary"} aria-pressed={index === queue} onClick={() => setQueue(index)}>
            {label}
          </Button>
        ))}
      </div>
      <Queue key={queue} filter={QUEUES[queue].filter} label={QUEUES[queue].label} />
    </>
  );
}

function Queue({ filter, label }: { filter: string; label: string }) {
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<ResultNotice | null>(null);
  const path = `/tickets?scope=all&open=true&limit=25&${filter}`;

  useEffect(() => {
    let active = true;
    api<Page>("GET", path).then(
      (next) => { if (active) { setPage(next); setError(""); } },
      (failure) => { if (active) setError(failureText(failure)); },
    );
    return () => { active = false; };
  }, [path, revision]);

  const current = selected ?? page?.items[0]?.id;

  async function loadMore() {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<Page>("GET", `${path}&cursor=${encodeURIComponent(page.nextCursor)}`);
      setPage({ items: [...new Map([...page.items, ...next.items].map((item) => [item.id, item])).values()], nextCursor: next.nextCursor });
    } catch (failure) {
      setNotice({ kind: "error", text: failureText(failure) });
    } finally {
      setMore(false);
    }
  }

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(15rem,21rem)_minmax(0,1fr)]">
      <section aria-label={label} className="rounded-md border border-app-border bg-app-surface">
        <div className="flex items-center justify-between gap-2 border-b border-app-border px-3 py-2">
          <h2 className="font-semibold">{label}</h2>
          <Button kind="ghost" size="sm" disabled={more} onClick={() => setRevision((value) => value + 1)}>새로고침</Button>
        </div>
        {error ? <InlineNotification kind="error" title={error} hideCloseButton /> : null}
        {!page && !error ? <div className="p-3"><SkeletonText paragraph lineCount={4} /></div> : null}
        {page?.items.length === 0 ? <p className="p-4 text-sm text-(--cds-text-secondary)">조건에 맞는 티켓이 없습니다.</p> : null}
        <ul className="max-h-[70vh] overflow-y-auto divide-y divide-app-border">
          {page?.items.map((item) => (
            <li key={item.id}>
              <button type="button" aria-pressed={current === item.id} className="grid w-full cursor-pointer gap-1 p-3 text-left hover:bg-(--cds-layer-hover) aria-pressed:bg-(--cds-layer-selected)" onClick={() => setSelected(item.id)}>
                <span className="flex flex-wrap items-center gap-2 text-xs text-(--cds-text-secondary)">
                  {item.number}<Tag size="sm" type={PRIORITY_TAGS[item.priority]}>{PRIORITY_NAMES[item.priority]}</Tag>
                </span>
                <span className="break-words font-medium">{item.title}</span>
                <span className="break-words text-xs text-(--cds-text-secondary)">{item.customer?.name ?? "부서 미지정"} · {item.assignee?.name ?? "미배정"}</span>
                <span className="text-xs text-(--cds-text-secondary)">{dateTime(item.updatedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
        {page?.nextCursor ? <Button kind="ghost" size="sm" disabled={more} onClick={() => void loadMore()}>더 보기</Button> : null}
      </section>
      <section aria-label="티켓 미리보기" className="min-w-0 rounded-md border border-app-border bg-app-surface p-4">
        {current ? <OpsTicketDetail key={current} ticketId={current} intake onIntakeChanged={() => {
          setSelected(current);
          setRevision((value) => value + 1);
        }} /> : <p className="text-sm text-(--cds-text-secondary)">티켓을 선택하면 요청과 대화를 확인할 수 있습니다.</p>}
      </section>
      <ResultToast notice={notice} onDismiss={() => setNotice(null)} />
    </div>
  );
}
