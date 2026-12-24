"use client";

import { Add, ArrowRight, Checkmark, Close, Hashtag, Pin, Search } from "@carbon/icons-react";
import { Button, InlineLoading, InlineNotification, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { NewMessageStatus } from "@/components/new-message-status";
import { ResultToast, type ResultNotice } from "@/components/result-toast";
import { PageTitle } from "@/components/shell";
import { api, dateTime, failureText } from "@/lib/api";
import { WORK_CHANNEL_EVENT_NAMES, WORK_CHANNEL_MODES, type WorkChannel, type WorkChannelMessage } from "@/lib/work-channels";
import { readWorkChannelTimeline, refreshWorkChannelHead, type WorkChannelTimeline } from "@/lib/work-channel-timeline";
import { ChannelComposer, ChannelForm, SubscriptionForm } from "./channel-forms";

type ChannelList = { items: WorkChannel[]; canManage: boolean; unreadCount: number };
type TimelineSnapshot = { url: string; data: WorkChannelTimeline; expanded: boolean };
type Filter = "all" | "unread" | "pinned";
const FILTERS: Record<Filter, string> = { all: "전체", unread: "읽지 않음", pinned: "고정됨" };

function useWorkChannelList() {
  const [data, setData] = useState<ChannelList | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(() => api<ChannelList>("GET", "/work-channels").then(
    (value) => { setData(value); setError(""); },
    (failure) => setError(failureText(failure)),
  ), []);
  useEffect(() => {
    void reload();
    const interval = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 20_000);
    return () => clearInterval(interval);
  }, [reload]);
  return { data, error, reload };
}

function useTimeline(url: string, revision: number, enabled = true) {
  const [snapshot, setSnapshot] = useState<TimelineSnapshot | null>(null);
  const [error, setError] = useState<{ url: string; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const latest = useRef<TimelineSnapshot | null>(null);
  const loadMore = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let pending = 0;
    let paging = false;
    const [base, query] = url.split("?", 2);
    const pageSize = Number(new URLSearchParams(query).get("limit"));
    function readPage(limit: number, cursor?: string) {
      const params = new URLSearchParams(query);
      params.set("limit", String(limit));
      if (cursor) params.set("cursor", cursor);
      return api<WorkChannelTimeline>("GET", `${base}?${params}`);
    }

    let request = 0;
    async function load(mode: "refresh" | "poll" | "more") {
      const append = mode === "more";
      const current = latest.current?.url === url ? latest.current : null;
      const cursor = current?.data.nextCursor;
      if (!active || paging || (append ? !cursor : pending !== 0)) return;
      const id = ++request;
      pending = id;
      paging = append;
      if (append) setLoadingMore(url);
      function readCurrentPage(limit: number, after?: string) {
        if (!active || pending !== id) throw new DOMException("Timeline request superseded", "AbortError");
        return readPage(limit, after);
      }
      try {
        let data: WorkChannelTimeline;
        if (append && current && cursor) {
          const next = await readCurrentPage(pageSize, cursor);
          const known = new Set(current.data.items.map(({ id }) => id));
          data = { items: [...current.data.items, ...next.items.filter(({ id }) => !known.has(id))], nextCursor: next.nextCursor };
        } else if (mode === "poll" && current?.expanded) {
          data = await refreshWorkChannelHead(readCurrentPage, pageSize, current.data);
        } else {
          data = await readWorkChannelTimeline(readCurrentPage, pageSize, current?.expanded ? current.data : undefined);
        }
        if (!active || pending !== id) return;
        const next = { url, data, expanded: append || Boolean(current?.expanded) };
        latest.current = next;
        setSnapshot(next);
        setError(null);
      } catch (failure) {
        if (active && pending === id) setError({ url, message: failureText(failure) });
      } finally {
        if (active && pending === id) {
          pending = 0;
          paging = false;
          setLoadingMore(null);
        }
      }
    }
    loadMore.current = () => load("more");
    void load("refresh");
    const interval = setInterval(() => { if (document.visibilityState === "visible") void load("poll"); }, 20_000);
    return () => { active = false; loadMore.current = null; clearInterval(interval); };
  }, [url, revision, enabled]);

  return {
    data: snapshot?.url === url ? snapshot.data : null,
    error: error?.url === url ? error.message : "",
    loadingMore: loadingMore === url,
    more: () => loadMore.current?.(),
  };
}

export function WorkChannels({ startUnread }: { startUnread: boolean }) {
  const { data, error, reload } = useWorkChannelList();
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(startUnread ? "unread" : "all");
  const [create, setCreate] = useState(false);
  const [notice, setNotice] = useState<ResultNotice | null>(null);
  const channel = data?.items.find((item) => item.id === selected)
    ?? (startUnread ? data?.items.find((item) => item.unreadCount > 0) : undefined)
    ?? data?.items[0];

  return (
    <div>
      <PageTitle title="알림 채널" description="운영 알림과 팀 메시지를 한 곳에서 확인합니다."
        actions={data?.canManage && <Button renderIcon={Add} onClick={() => setCreate(true)}>채널 만들기</Button>} />
      {error && <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} />}
      {!data && !error && <InlineLoading description="채널 불러오는 중" />}
      {data && data.items.length === 0 && (
        <div className="border border-(--cds-border-subtle-00) bg-(--cds-background) p-8">
          <h2 className="text-lg font-semibold">볼 수 있는 채널이 없습니다</h2>
          <p className="mt-2 text-sm text-(--cds-text-secondary)">{data.canManage ? "채널을 만들어 팀이나 프로젝트의 운영 알림을 받을 수 있습니다." : "팀 또는 프로젝트에 채널이 열리면 여기에 표시됩니다."}</p>
        </div>
      )}
      {channel && data && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(11rem,13rem)_minmax(0,1fr)]">
          <nav aria-label="채널 목록" className="min-w-0 border border-(--cds-border-subtle-00) bg-(--cds-background)">
            <div className="flex items-center justify-between gap-2 border-b border-(--cds-border-subtle-00) px-3 py-3 text-sm">
              <h2 className="font-semibold">채널</h2>
              {data.unreadCount > 0 && <span className="text-xs text-(--cds-text-secondary)">읽지 않음 {data.unreadCount}</span>}
            </div>
            <ul className="max-h-52 overflow-y-auto p-1 lg:max-h-[70vh]">
              {data.items.map((item) => (
                <li key={item.id}>
                  <button type="button" aria-current={item.id === channel.id ? "true" : undefined}
                    onClick={() => { setSelected(item.id); setFilter(startUnread && item.unreadCount > 0 ? "unread" : "all"); }}
                    className={`flex w-full items-center gap-2 border-l-2 px-2 py-2 text-left text-sm hover:bg-app-info-tint ${item.id === channel.id ? "border-(--cds-border-interactive) bg-app-info-tint font-semibold" : "border-transparent"}`}>
                    <Hashtag size={16} className="shrink-0 text-(--cds-text-secondary)" aria-hidden />
                    <span className="min-w-0 flex-1 break-words">{item.name}</span>
                    {item.unreadCount > 0 && <span className="rounded-full bg-[#0043ce] px-2 py-0.5 text-xs text-white" aria-label={`읽지 않은 알림 ${item.unreadCount}개`}>{item.unreadCount}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <ChannelView key={channel.id} channel={channel} canManage={data.canManage} filter={filter} onFilter={setFilter}
            onArchived={() => setNotice({ kind: "success", text: `#${channel.name} 채널을 보관했습니다.` })}
            onChanged={() => { void reload(); window.dispatchEvent(new Event("unknot-channel-read")); }} />
        </div>
      )}
      {create && <ChannelForm onClose={() => setCreate(false)} onSaved={(id) => {
        setCreate(false);
        setSelected(id);
        setFilter("all");
        void reload();
      }} />}
      <ResultToast notice={notice} onDismiss={() => setNotice(null)} />
    </div>
  );
}

function ChannelView({ channel, canManage, filter, onFilter, onChanged, onArchived }: {
  channel: WorkChannel; canManage: boolean; filter: Filter; onFilter: (filter: Filter) => void; onChanged: () => void; onArchived: () => void;
}) {
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<"edit" | "subscribe" | "archive" | null>(null);
  const [thread, setThread] = useState<WorkChannelMessage | null>(null);
  const [actionError, setActionError] = useState("");
  const [archiveError, setArchiveError] = useState<ResultNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams({ limit: "20" });
  if (query) params.set("q", query);
  if (filter === "unread") params.set("unread", "true");
  if (filter === "pinned") params.set("pinned", "true");
  const base = `/work-channels/${channel.id}/messages`;
  const timeline = useTimeline(`${base}?${params}`, revision);
  const pinned = useTimeline(`${base}?pinned=true&limit=3`, revision, filter !== "pinned");

  function refresh() {
    setRevision((value) => value + 1);
    onChanged();
  }

  async function action(body: object) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await api("PATCH", base, { body });
      refresh();
    } catch (failure) {
      setActionError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (busy) return;
    setBusy(true);
    setArchiveError(null);
    try {
      await api("PATCH", `/work-channels/${channel.id}`, { body: { action: "archive" } });
      setDialog(null);
      onArchived();
      onChanged();
    } catch (failure) {
      setArchiveError({ kind: "error", text: failureText(failure) });
    } finally {
      setBusy(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(draftQuery.trim());
  }

  return (
    <div className={`grid min-w-0 items-start gap-4 ${thread ? "2xl:grid-cols-[minmax(0,1fr)_minmax(21rem,0.7fr)]" : ""}`}>
      <section className="min-w-0 border border-(--cds-border-subtle-00) bg-(--cds-background)" aria-label={`${channel.name} 채널`}>
        <header className="grid gap-4 border-b border-(--cds-border-subtle-00) p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-xs text-(--cds-text-secondary)">{channel.team ? `팀 · ${channel.team.name}` : channel.project ? `프로젝트 · ${channel.project.name}` : "전체 담당자"}</span>
              <h2 className="mt-1 flex items-start gap-1 break-words text-xl font-semibold"><Hashtag size={22} className="mt-0.5 shrink-0 text-(--cds-link-secondary)" aria-hidden /><span className="min-w-0">{channel.name}</span></h2>
              {channel.description && <p className="mt-2 break-words text-sm text-(--cds-text-secondary)">{channel.description}</p>}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button kind="tertiary" size="sm" onClick={() => setDialog("subscribe")}>내 알림 설정</Button>
              {canManage && <Button kind="ghost" size="sm" onClick={() => setDialog("edit")}>채널 설정</Button>}
            </div>
          </div>
          <p className="text-xs text-(--cds-text-secondary)">내 구독 · {WORK_CHANNEL_MODES[channel.subscription.mode]}</p>
          <form className="flex items-end gap-2" onSubmit={search}>
            <div className="min-w-0 flex-1">
              <TextInput id="channel-search" labelText="채널 검색" hideLabel placeholder="메시지, 티켓 번호, 저장소 검색"
                maxLength={150} value={draftQuery} onChange={(e) => setDraftQuery(e.target.value)} />
            </div>
            <Button kind="secondary" size="md" type="submit" renderIcon={Search}>검색</Button>
            {query && <Button kind="ghost" size="md" onClick={() => { setDraftQuery(""); setQuery(""); }}>지우기</Button>}
          </form>
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(FILTERS).map(([value, label]) => (
              <Button key={value} size="sm" kind={filter === value ? "secondary" : "ghost"} aria-pressed={filter === value}
                onClick={() => onFilter(value as Filter)}>{label}</Button>
            ))}
            <Button className="ml-auto" kind="ghost" size="sm" onClick={refresh}>새로고침</Button>
          </div>
        </header>
        {filter !== "pinned" && (pinned.data?.items.length ?? 0) > 0 && (
          <section aria-label="고정 메시지" className="border-b border-(--cds-border-subtle-00) bg-(--cds-layer-01) p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><Pin size={16} aria-hidden />고정 메시지</h3>
            <ul className="mt-2 grid gap-1">
              {pinned.data?.items.map((message) => <li key={message.id} className="min-w-0">
                <button type="button" className="block max-w-full truncate text-left text-sm text-(--cds-link-secondary) underline" onClick={() => setThread(message)}>{message.body}</button>
              </li>)}
            </ul>
            {pinned.data?.nextCursor && <Button kind="ghost" size="sm" onClick={() => onFilter("pinned")}>고정 메시지 모두 보기</Button>}
          </section>
        )}
        {actionError && <InlineNotification className="m-4" kind="error" lowContrast hideCloseButton title={actionError} />}
        <TimelineStatus timeline={timeline} empty={query ? "검색 결과가 없습니다." : filter === "unread" ? "읽지 않은 알림이 없습니다." : filter === "pinned" ? "고정한 메시지가 없습니다." : "첫 메시지를 보내거나 선택한 이벤트가 들어오면 여기에 표시됩니다."} />
        {!query && filter !== "pinned" && <NewMessageStatus key={filter} items={timeline.data?.items} label="새 채널 메시지" />}
        <ol className="divide-y divide-(--cds-border-subtle-00)">
          {timeline.data?.items.map((item) => (
            <li key={item.id} className={item.unread || item.unreadReplies ? "bg-app-info-tint/60" : undefined}>
              <MessageBody message={item} />
              <div className="flex flex-wrap gap-1 px-3 pb-3">
                <Button kind="ghost" size="sm" onClick={() => setThread(item)}>
                  스레드{item.replyCount > 0 ? ` ${item.replyCount}` : ""}{item.unreadReplies > 0 ? ` · 읽지 않음 ${item.unreadReplies}` : ""}
                </Button>
                {item.unread && <Button kind="ghost" size="sm" disabled={busy} onClick={() => void action({ action: "read", ids: [item.id] })}>읽음 표시</Button>}
                <Button kind="ghost" size="sm" disabled={busy} renderIcon={Checkmark} aria-pressed={item.acknowledged}
                  onClick={() => void action({ action: "acknowledge", id: item.id, active: !item.acknowledged })}>
                  {item.acknowledged ? "확인 취소" : "확인했어요"}
                </Button>
                {canManage && <Button kind="ghost" size="sm" disabled={busy} renderIcon={Pin} aria-pressed={Boolean(item.pinnedAt)}
                  onClick={() => void action({ action: "pin", id: item.id, active: !item.pinnedAt })}>{item.pinnedAt ? "고정 해제" : "고정"}</Button>}
              </div>
              {item.acknowledgers.length > 0 && <p className="break-words px-4 pb-3 text-xs text-(--cds-text-secondary)">확인한 사람 · {item.acknowledgers.join(", ")}</p>}
            </li>
          ))}
        </ol>
        <More timeline={timeline} />
        <ChannelComposer channelId={channel.id} onPosted={() => { onFilter("all"); setQuery(""); setDraftQuery(""); refresh(); }} />
        {canManage && <div className="flex justify-end px-2 py-1"><Button kind="danger--ghost" size="sm" disabled={busy} onClick={() => {
          setArchiveError(null);
          setDialog("archive");
        }}>채널 보관</Button></div>}
      </section>
      {thread && <Thread key={thread.id} channelId={channel.id} root={thread} onClose={() => setThread(null)} onChanged={refresh} />}
      {dialog === "edit" && <ChannelForm channel={channel} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); onChanged(); }} />}
      {dialog === "subscribe" && <SubscriptionForm channel={channel} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); refresh(); }} />}
      {dialog === "archive" && (
        <Modal open danger modalHeading="채널 보관" primaryButtonText="보관" secondaryButtonText="취소" primaryButtonDisabled={busy}
          onRequestClose={() => { if (!busy) setDialog(null); }} onRequestSubmit={() => void archive()}>
          <p>#{channel.name} 채널이 목록에서 숨겨지고 새 알림 수신이 멈춥니다.</p>
          <ResultToast notice={archiveError} onDismiss={() => setArchiveError(null)} className="mt-3" />
        </Modal>
      )}
    </div>
  );
}

function MessageBody({ message }: { message: WorkChannelMessage }) {
  return (
    <div className="grid min-w-0 gap-2 px-4 pt-4 pb-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className={message.event ? "font-semibold text-(--cds-link-secondary)" : "font-semibold"}>{message.event ? WORK_CHANNEL_EVENT_NAMES[message.event] : message.author ?? "담당자"}</span>
        <time className="text-(--cds-text-secondary)" dateTime={message.createdAt}>{dateTime(message.createdAt)}</time>
        {message.pinnedAt && <span className="flex items-center gap-1 text-(--cds-text-secondary)"><Pin size={14} aria-hidden />고정됨</span>}
        {message.unread && <span className="text-(--cds-link-secondary)">새 알림</span>}
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
      {message.mentions.length > 0 && <p className="flex flex-wrap gap-2 text-xs text-(--cds-link-secondary)">{message.mentions.map((name, index) => <span key={index} className="rounded bg-(--cds-highlight) px-1.5 py-0.5">@{name}</span>)}</p>}
      {message.sourcePath && <Link href={message.sourcePath} className="flex w-fit items-center gap-1 text-sm text-(--cds-link-secondary) underline">원본 보기 <ArrowRight size={14} aria-hidden /></Link>}
    </div>
  );
}

function TimelineStatus({ timeline, empty }: { timeline: ReturnType<typeof useTimeline>; empty: string }) {
  if (timeline.error) return <InlineNotification className="m-4" kind="error" lowContrast hideCloseButton title={timeline.error} />;
  if (!timeline.data) return <InlineLoading className="p-4" description="메시지 불러오는 중" />;
  if (!timeline.data.items.length) return <p className="p-6 text-sm text-(--cds-text-secondary)">{empty}</p>;
  return null;
}

function More({ timeline }: { timeline: ReturnType<typeof useTimeline> }) {
  return timeline.data?.nextCursor ? <div className="border-t border-(--cds-border-subtle-00) px-3 py-1"><Button kind="ghost" size="sm" disabled={timeline.loadingMore} onClick={() => void timeline.more()}>이전 메시지 더 보기</Button></div> : null;
}

function Thread({ channelId, root, onClose, onChanged }: { channelId: string; root: WorkChannelMessage; onClose: () => void; onChanged: () => void }) {
  const [revision, setRevision] = useState(0);
  const [readRoot, setReadRoot] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/work-channels/${channelId}/messages`;
  const timeline = useTimeline(`${base}?parent=${root.id}&limit=30`, revision);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    if (window.innerWidth < 1536) panel.current?.scrollIntoView({ block: "start" });
  }, []);
  const unread = [
    ...(root.unread && !readRoot ? [root.id] : []),
    ...(timeline.data?.items ?? []).filter((item) => item.unread).map((item) => item.id),
  ];

  function refresh() {
    setRevision((value) => value + 1);
    onChanged();
  }
  async function markRead() {
    setBusy(true);
    setError("");
    try {
      for (let offset = 0; offset < unread.length; offset += 100) {
        await api("PATCH", base, { body: { action: "read", ids: unread.slice(offset, offset + 100) } });
      }
      setReadRoot(true);
      refresh();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside aria-label="스레드" className="min-w-0 scroll-mt-16 border border-(--cds-border-subtle-00) bg-(--cds-background)" ref={panel} tabIndex={-1}>
      <header className="flex items-center justify-between border-b border-(--cds-border-subtle-00) px-4 py-2">
        <h2 className="text-base font-semibold">스레드</h2>
        <Button kind="ghost" size="sm" renderIcon={Close} onClick={onClose}>닫기</Button>
      </header>
      <div className="border-b border-(--cds-border-subtle-00) bg-(--cds-layer-01) pb-2"><MessageBody message={{ ...root, unread: root.unread && !readRoot }} /></div>
      {error && <InlineNotification className="m-4" kind="error" lowContrast hideCloseButton title={error} />}
      <TimelineStatus timeline={timeline} empty="아직 답글이 없습니다." />
      <NewMessageStatus items={timeline.data?.items} label="새 스레드 답글" />
      <More timeline={timeline} />
      <ol className="divide-y divide-(--cds-border-subtle-00)">
        {timeline.data?.items.slice().reverse().map((item) => <li key={item.id} className={item.unread ? "bg-app-info-tint/60" : undefined}><MessageBody message={item} /></li>)}
      </ol>
      {unread.length > 0 && <Button kind="ghost" size="sm" disabled={busy} onClick={() => void markRead()}>표시된 알림 읽음</Button>}
      <ChannelComposer channelId={channelId} parentId={root.id} onPosted={refresh} />
    </aside>
  );
}
