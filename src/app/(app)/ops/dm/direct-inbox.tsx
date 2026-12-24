"use client";

import { Add, Chat, Search, Send } from "@carbon/icons-react";
import { Button, InlineLoading, InlineNotification, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { NewMessageStatus } from "@/components/new-message-status";
import { PageTitle } from "@/components/shell";
import { api, ApiFailure, dateTime, failureText, newKey } from "@/lib/api";
import { useStaffEventStream } from "@/lib/staff-event-stream";

type Person = { id: string; name: string };
type Conversation = { id: string; people: Person[]; unreadCount: number; updatedAt: string };
type Message = { id: string; author: string; own: boolean; body: string; createdAt: string; readBy: string[] };
type Page<T> = { items: T[]; nextCursor: string | null };
type Timeline = Page<Message> & { people: (Person & { readAt: string | null })[] };
const endpoint = "/direct-messages";
const titleOf = (people: Person[]) => people.map((person) => person.name).join(", ");

function useDirectPage<T extends { id: string }, P extends Page<T>>(path: string, revision = 0) {
  const [page, setPage] = useState<P | null>(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const current = useRef({ version: 0 });
  const refresh = useCallback(() => {
    const request = ++current.current.version;
    return api<P>("GET", path).then((next) => {
      if (request !== current.current.version) return;
      setPage((before) => {
        if (!before || before.items.length <= next.items.length) return next;
        const currentIds = new Set(next.items.map(({ id }) => id));
        if (!before.items.some(({ id }) => currentIds.has(id))) return next;
        const older = before.items.filter(({ id }) => !currentIds.has(id));
        return { ...next, items: [...next.items, ...older], nextCursor: before.nextCursor };
      });
      setError("");
    }, (failure) => { if (request === current.current.version) setError(failureText(failure)); });
  }, [path]);
  useEffect(() => {
    const state = current.current;
    void refresh();
    return () => { ++state.version; };
  }, [refresh, revision]);
  useStaffEventStream(true, "change", refresh);

  async function more() {
    if (!page?.nextCursor || loadingMore) return;
    const cursor = page.nextCursor;
    setLoadingMore(true);
    try {
      const next = await api<P>("GET", `${path}&cursor=${encodeURIComponent(cursor)}`);
      setPage((before) => {
        if (!before || before.nextCursor !== cursor) return before;
        const known = new Set(before.items.map(({ id }) => id));
        return { ...next, items: [...before.items, ...next.items.filter(({ id }) => !known.has(id))] };
      });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setLoadingMore(false);
    }
  }
  return { page, error, refresh, loadingMore, more };
}

export function DirectInbox({ selected }: { selected?: string }) {
  const router = useRouter();
  const { page, error, refresh, loadingMore, more } = useDirectPage<Conversation, Page<Conversation>>(`${endpoint}?limit=25`);
  const [composer, setComposer] = useState(false);
  return (
    <>
      <PageTitle title="DM" description="담당자와 1:1 또는 그룹 대화를 시작합니다." actions={
        <Button renderIcon={Add} onClick={() => setComposer(true)}>새 대화</Button>
      } />
      <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
        <nav aria-label="DM 대화 목록" className="min-w-0 border border-(--cds-border-subtle-00) bg-(--cds-background)">
          <h2 className="border-b border-(--cds-border-subtle-00) px-4 py-3 text-sm font-semibold">내 대화</h2>
          {error && <InlineNotification className="m-2" kind="error" lowContrast hideCloseButton title={error} />}
          {!page && !error && <InlineLoading className="px-4 py-2" description="대화 불러오는 중" />}
          {page?.items.length === 0 && <p className="p-4 text-sm text-(--cds-text-secondary)">아직 대화가 없습니다.</p>}
          <ul className="max-h-52 overflow-y-auto md:max-h-[70vh]">
            {page?.items.map((item) => (
              <li key={item.id}>
                <Link href={`/ops/dm?conversation=${item.id}`} aria-current={item.id === selected ? "page" : undefined} scroll={false}
                  className={`flex items-center gap-2 border-l-2 px-4 py-3 text-sm hover:bg-app-info-tint ${item.id === selected ? "border-(--cds-border-interactive) bg-app-info-tint font-semibold" : "border-transparent"}`}>
                  <Chat size={18} aria-hidden className="shrink-0 text-(--cds-text-secondary)" />
                  <span className="min-w-0 flex-1 truncate">{titleOf(item.people)}</span>
                  {item.unreadCount > 0 && <span aria-label={`읽지 않은 메시지 ${item.unreadCount}개`} className="rounded-full bg-[#0043ce] px-2 py-0.5 text-xs text-white">{item.unreadCount}</span>}
                </Link>
              </li>
            ))}
          </ul>
          {page?.nextCursor && <Button kind="ghost" size="sm" disabled={loadingMore} onClick={() => void more()}>대화 더 보기</Button>}
        </nav>
        {selected ? <ConversationPanel key={selected} id={selected} onChanged={refresh} /> : (
          <section className="flex min-h-64 items-center justify-center border border-(--cds-border-subtle-00) bg-(--cds-background) p-6 text-center">
            <div className="grid justify-items-center gap-3">
              <Chat size={32} className="text-(--cds-link-primary)" aria-hidden />
              <h2 className="text-lg font-semibold">대화를 선택하세요</h2>
              <p className="text-sm text-(--cds-text-secondary)">목록에서 이어서 보거나 새 대화를 만듭니다.</p>
            </div>
          </section>
        )}
      </div>
      {composer && <NewConversation onClose={() => setComposer(false)} onStarted={(id) => {
        setComposer(false);
        void refresh();
        router.push(`/ops/dm?conversation=${id}`, { scroll: false });
      }} />}
    </>
  );
}

function NewConversation({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<Person[] | null>(null);
  const [selected, setSelected] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      api<{ items: Person[] }>("GET", `${endpoint}/people?q=${encodeURIComponent(query)}`).then(
        ({ items }) => { if (live) setChoices(items); },
        (failure) => { if (live) { setChoices([]); setError(failureText(failure)); } },
      );
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);

  async function start() {
    if (!selected.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id: string }>("POST", endpoint, { body: { recipients: selected.map(({ id }) => id) } });
      onStarted(result.id);
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.fieldCode("recipients") ? "참여할 수 있는 담당자를 다시 선택해 주세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open modalHeading="새 대화" primaryButtonText="대화 열기" secondaryButtonText="취소"
      primaryButtonDisabled={!selected.length || busy} onRequestClose={() => { if (!busy) onClose(); }} onRequestSubmit={() => void start()}>
      <div className="grid gap-4">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        <TextInput id="dm-recipient-search" labelText="참여자 검색" placeholder="담당자 이름" value={query} maxLength={100}
          onChange={(event) => { setQuery(event.target.value); setChoices(null); setError(""); }} />
        <p className="text-sm text-(--cds-text-secondary)">선택한 담당자 {selected.length}명 · 최대 19명</p>
        {selected.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="선택한 담당자">
            {selected.map((person) => <li key={person.id}><button type="button" className="rounded bg-(--cds-highlight) px-2 py-1 text-sm text-(--cds-link-secondary)"
              aria-label={`${person.name} 선택 취소`} onClick={() => setSelected(selected.filter(({ id }) => id !== person.id))}>{person.name} ×</button></li>)}
          </ul>
        )}
        {!choices ? <InlineLoading description="담당자 불러오는 중" /> : (
          <ul className="max-h-52 overflow-y-auto divide-y divide-(--cds-border-subtle-00)" aria-label="검색된 담당자">
            {choices.length === 0 && <li className="py-2 text-sm text-(--cds-text-secondary)">찾은 담당자가 없습니다.</li>}
            {choices.map((person) => (
              <li key={person.id}>
                <Button size="sm" kind="ghost" type="button" renderIcon={Add} disabled={selected.length >= 19 || selected.some(({ id }) => id === person.id)}
                  onClick={() => setSelected([...selected, person])}>{person.name}</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function ConversationPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const params = new URLSearchParams({ limit: "30", q: query });
  return (
    <section className="min-w-0 border border-(--cds-border-subtle-00) bg-(--cds-background)" aria-label="DM 대화">
      <ConversationTimeline key={query} id={id} path={`${endpoint}/${encodeURIComponent(id)}?${params}`} search={Boolean(query)} onChanged={onChanged} revision={revision} composer={
        <MessageComposer id={id} onSent={() => { setQuery(""); setDraftQuery(""); setRevision((value) => value + 1); }} />
      } controls={
        <form className="flex w-full items-end gap-2 sm:w-auto" onSubmit={(event) => { event.preventDefault(); setQuery(draftQuery.trim()); }}>
          <div className="min-w-0 flex-1"><TextInput id="dm-search" hideLabel labelText="대화 검색" placeholder="이 대화에서 검색" value={draftQuery} maxLength={150}
            onChange={(event) => setDraftQuery(event.target.value)} /></div>
          <Button type="submit" kind="tertiary" size="md" renderIcon={Search}>검색</Button>
          {query && <Button size="md" kind="ghost" onClick={() => { setDraftQuery(""); setQuery(""); }}>지우기</Button>}
        </form>
      } />
    </section>
  );
}

function ConversationTimeline({ id, path, search, controls, composer, onChanged, revision }: {
  id: string; path: string; search: boolean; controls: ReactNode; composer: ReactNode; onChanged: () => void; revision: number;
}) {
  const { page, error, loadingMore, more } = useDirectPage<Message, Timeline>(path, revision);
  const scroller = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const previousTop = useRef<number | null>(null);
  const sentRevision = useRef(revision);
  const follow = useRef(true);
  const latest = page?.items[0]?.id;
  const itemCount = page?.items.length ?? 0;
  const read = useRef<string | null>(null);

  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area) return;
    if (sentRevision.current !== revision) {
      sentRevision.current = revision;
      follow.current = true;
      previousTop.current = null;
    }
    if (previousTop.current !== null) {
      area.scrollTop = area.scrollHeight - previousTop.current;
      previousTop.current = null;
    } else if (!search && follow.current) {
      area.scrollTop = area.scrollHeight;
    }
  }, [latest, itemCount, search, revision]);

  useEffect(() => {
    const target = bottom.current;
    if (search || !latest || !target) return;
    let visible = false;
    let active = true;
    const mark = () => {
      if (!active || !visible || document.visibilityState !== "visible" || read.current === latest) return;
      read.current = latest;
      void api("PATCH", `${endpoint}/${id}`, { body: { messageId: latest } }).then(onChanged, () => {
        if (read.current === latest) read.current = null;
      });
    };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; mark(); }, { root: scroller.current, threshold: 1 });
    observer.observe(target);
    document.addEventListener("visibilitychange", mark);
    return () => {
      active = false;
      observer.disconnect();
      document.removeEventListener("visibilitychange", mark);
    };
  }, [id, latest, search, onChanged]);

  async function moreHistory() {
    const area = scroller.current;
    if (area) previousTop.current = area.scrollHeight - area.scrollTop;
    follow.current = false;
    await more();
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--cds-border-subtle-00) p-4">
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold">{page ? titleOf(page.people) : "대화"}</h2>
          {page && <p className="mt-1 text-xs text-(--cds-text-secondary)">{page.people.length === 1 ? "1:1 대화" : `그룹 DM · ${page.people.length + 1}명`}</p>}
        </div>
        {page && controls}
      </header>
      {!search && <NewMessageStatus items={page?.items} label="새 DM 메시지" />}
      <div ref={scroller} onScroll={(event) => {
        const area = event.currentTarget;
        follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 60;
      }} className="min-h-48 max-h-[56vh] overflow-y-auto px-4 py-3">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        {!page && !error && <InlineLoading description="메시지 불러오는 중" />}
        {page?.items.length === 0 && <p className="py-5 text-sm text-(--cds-text-secondary)">{search ? "검색 결과가 없습니다." : "첫 메시지를 보내 보세요."}</p>}
        {page?.nextCursor && (
          <div className="flex justify-center pb-3"><Button size="sm" kind="ghost" disabled={loadingMore} onClick={() => void moreHistory()}>이전 메시지 더 보기</Button></div>
        )}
        <ol className="grid gap-4" aria-label="메시지">
          {page?.items.slice().reverse().map((message) => {
            const readBy = page.people.filter(({ readAt }) => readAt && readAt >= message.createdAt).map(({ name }) => name);
            return <li key={message.id} className={`grid max-w-[min(85%,40rem)] gap-1 ${message.own ? "justify-self-end" : "justify-self-start"}`}>
              <div className={`flex flex-wrap items-baseline gap-x-2 text-xs ${message.own ? "justify-end" : ""}`}>
                <span className="font-semibold">{message.own ? "나" : message.author}</span>
                <time dateTime={message.createdAt} className="text-(--cds-text-secondary)">{dateTime(message.createdAt)}</time>
              </div>
              <p className={`whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ${message.own ? "bg-(--cds-highlight)" : "bg-(--cds-layer-01)"}`}>{message.body}</p>
              {message.own && readBy.length > 0 && <span className="text-right text-xs text-(--cds-text-secondary)" title={readBy.join(", ")}>읽음 {readBy.length}</span>}
            </li>;
          })}
        </ol>
        <div ref={bottom} className="h-px" aria-hidden />
      </div>
      {page && composer}
    </>
  );
}

function MessageComposer({ id, onSent }: { id: string; onSent: () => void }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const draft = useRef<{ body: string; key: string } | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setError("");
    const text = body.trim();
    if (draft.current?.body !== text) draft.current = { body: text, key: newKey() };
    try {
      await api("POST", `${endpoint}/${id}`, { body: { body: text, clientId: draft.current.key } });
      draft.current = null;
      setBody("");
      onSent();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-2 border-t border-(--cds-border-subtle-00) bg-(--cds-layer-01) p-4" onSubmit={(event) => void send(event)}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      <TextArea id="dm-compose" labelText="메시지" placeholder="메시지 쓰기" value={body} rows={2} maxLength={4000}
        disabled={busy} onChange={(event) => setBody(event.target.value)} />
      <div className="flex justify-end"><Button type="submit" size="sm" renderIcon={Send} disabled={busy || !body.trim()}>보내기</Button></div>
    </form>
  );
}
