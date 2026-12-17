"use client";

import { Notification } from "@carbon/icons-react";
import { Button, HeaderGlobalAction, InlineLoading } from "@carbon/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, dateTime, failureText, NOTIFICATION_NAMES } from "@/lib/api";
import { useDirectMessageStream } from "@/lib/direct-message-stream";

type Item = {
  id: string;
  kind: string;
  ticket: { id: string; number: string } | null;
  task: { id: string; title: string } | null;
  detail: {
    title?: string;
    number?: string;
    by?: string;
    excerpt?: string;
    projectId?: string;
    repositoryId?: string;
    label?: string;
    fullName?: string;
    environment?: string | null;
    version?: string | null;
    result?: string;
    kind?: string;
  } | null;
  createdAt: string;
  readAt: string | null;
};
type Page = { items: Item[]; unreadCount: number; nextCursor: string | null };

const POLL_MS = 60_000;

/** 위쪽 메뉴의 알림(API 명세 13.10). 읽지 않은 수를 1분마다 확인하고, 누르면 읽음으로 바꾸고 그 화면으로 간다. */
export function NotificationBell({ staff }: { staff: boolean }) {
  const router = useRouter();
  const [unread, setUnread] = useState(0);
  const [channelUnread, setChannelUnread] = useState(0);
  const [directUnread, setDirectUnread] = useState(0);
  const totalUnread = unread + channelUnread + directUnread;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const buttonContainer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const count = useCallback(
    () =>
      api<Page>("GET", "/notifications?unread=true&limit=1", { redirectOnAuth: false }).then(
        (page) => setUnread(page.unreadCount),
        () => undefined,
      ),
    [],
  );
  useEffect(() => {
    void count();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void count();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [count]);

  const countChannels = useCallback(() => {
    if (!staff) return;
    void api<{ unreadCount: number }>("GET", "/work-channels?summary=true", { redirectOnAuth: false }).then(
      (result) => setChannelUnread(result.unreadCount), () => undefined,
    );
  }, [staff]);
  useEffect(() => {
    countChannels();
    const timer = setInterval(() => { if (document.visibilityState === "visible") countChannels(); }, POLL_MS);
    window.addEventListener("unknot-channel-read", countChannels);
    return () => {
      clearInterval(timer);
      window.removeEventListener("unknot-channel-read", countChannels);
    };
  }, [countChannels]);

  const countDirect = useCallback(() => {
    if (!staff) return;
    return api<{ unreadCount: number }>("GET", "/direct-messages?summary=true", { redirectOnAuth: false }).then(
      (result) => setDirectUnread(result.unreadCount), () => undefined,
    );
  }, [staff]);
  useDirectMessageStream(staff, countDirect);
  useEffect(() => { void countDirect(); }, [countDirect]);

  const load = useCallback(async (after: string | null) => {
    try {
      const page = await api<Page>("GET", `/notifications?limit=20${after ? `&cursor=${encodeURIComponent(after)}` : ""}`);
      setItems((before) => (after && before ? [...before, ...page.items] : page.items));
      setCursor(page.nextCursor);
      setUnread(page.unreadCount);
      setError("");
    } catch (failure) {
      setError(failureText(failure));
    }
  }, []);

  // 바깥을 누르거나 Esc 를 누르면 닫는다.
  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !buttonContainer.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (panel.current?.contains(document.activeElement)) {
        event.preventDefault();
        trigger.current?.focus();
      }
      setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const hrefOf = (item: Item) => {
    if (item.ticket) return staff ? `/ops/tickets/${item.ticket.id}` : `/portal/tickets/${item.ticket.id}`;
    if (item.detail?.projectId && item.detail.repositoryId) return `/ops/projects/${item.detail.projectId}/repositories/${item.detail.repositoryId}`;
    if (item.detail?.projectId) return `/ops/projects/${item.detail.projectId}`;
    return null;
  };

  async function choose(item: Item) {
    if (!item.readAt) {
      await api("POST", "/notifications/read", { body: { ids: [item.id] } }).catch(() => undefined);
      setUnread((n) => Math.max(0, n - 1));
      setItems((list) => list?.map((row) => (row.id === item.id ? { ...row, readAt: new Date().toISOString() } : row)) ?? null);
    }
    const href = hrefOf(item);
    if (href) {
      setOpen(false);
      router.push(href);
    }
  }

  async function readAll() {
    await api("POST", "/notifications/read", { body: { all: true } }).catch(() => undefined);
    setUnread(0);
    setItems((list) => list?.map((row) => ({ ...row, readAt: row.readAt ?? new Date().toISOString() })) ?? null);
  }

  return (
    <>
      <div ref={buttonContainer} className="relative">
        <HeaderGlobalAction
          ref={trigger}
          aria-label={totalUnread ? `알림 (읽지 않은 ${totalUnread}건)` : "알림"}
          aria-expanded={open}
          aria-controls={open ? "app-notification-panel" : undefined}
          isActive={open}
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next) { void load(null); countChannels(); void countDirect(); }
          }}
        >
          <Notification size={20} />
        </HeaderGlobalAction>
        {totalUnread ? (
          <span aria-hidden className="cds--white pointer-events-none absolute right-1.5 top-1.5 min-w-4 rounded-full bg-(--cds-support-error) px-1 text-center text-[10px] font-semibold leading-4 text-(--cds-text-on-color)">
            {totalUnread > 99 ? "99+" : totalUnread}
          </span>
        ) : null}
      </div>
      {open ? (
        <div id="app-notification-panel" ref={panel} role="dialog" aria-label="알림" className="app-notification-panel cds--white absolute right-0 top-12 z-[8000] flex max-h-[calc(100dvh-3rem)] w-[24rem] max-w-full flex-col border border-(--cds-border-subtle-00) bg-(--cds-background) text-(--cds-text-primary) shadow-lg">
          <div className="flex items-center justify-between border-b border-(--cds-border-subtle-00) px-4 py-2">
            <h2 className="text-sm font-semibold">알림 {unread ? <span className="font-normal text-(--cds-text-secondary)">· 읽지 않음 {unread}</span> : null}</h2>
            <Button kind="ghost" size="sm" disabled={!unread} onClick={() => void readAll()}>
              모두 읽음
            </Button>
          </div>
          {staff && (
            <button type="button" className="border-b border-(--cds-border-subtle-00) px-4 py-3 text-left text-sm text-(--cds-link-secondary) hover:bg-(--cds-layer-hover-01)"
              onClick={() => { setOpen(false); router.push("/ops/channels?unread=true"); }}>
              채널 알림{channelUnread ? ` · 읽지 않음 ${channelUnread}` : ""}
            </button>
          )}
          {staff && (
            <button type="button" className="border-b border-(--cds-border-subtle-00) px-4 py-3 text-left text-sm text-(--cds-link-secondary) hover:bg-(--cds-layer-hover-01)"
              onClick={() => { setOpen(false); router.push("/ops/dm"); }}>
              DM{directUnread ? ` · 읽지 않음 ${directUnread}` : ""}
            </button>
          )}
          <div className="overflow-y-auto">
            {error ? <p className="px-4 py-3 text-sm text-(--cds-text-error)">{error}</p> : null}
            {!items && !error ? <InlineLoading className="px-4 py-3" description="불러오는 중" /> : null}
            {items && items.length === 0 ? <p className="px-4 py-6 text-center text-sm text-(--cds-text-secondary)">알림이 없습니다.</p> : null}
            <ul>
              {items?.map((item) => {
                const title = item.ticket ? `${item.ticket.number} ${item.detail?.title ?? ""}` : (item.task?.title ?? item.detail?.title ?? repoNotice(item.detail));
                return (
                  <li key={item.id}>
                    <button type="button" className={`block w-full border-b border-(--cds-border-subtle-00) px-4 py-3 text-left hover:bg-(--cds-layer-hover-01) ${item.readAt ? "" : "bg-(--cds-highlight)"}`} onClick={() => void choose(item)}>
                      <span className="flex items-center gap-2 text-sm">
                        {item.readAt ? null : <span aria-label="읽지 않음" className="inline-block h-2 w-2 shrink-0 rounded-full bg-(--cds-interactive)" />}
                        <span className={item.readAt ? "" : "font-semibold"}>{NOTIFICATION_NAMES[item.kind] ?? item.kind}</span>
                        <span className="ml-auto shrink-0 text-xs text-(--cds-text-secondary)">{dateTime(item.createdAt)}</span>
                      </span>
                      {title ? <span className="mt-0.5 block truncate text-sm">{title}</span> : null}
                      {item.kind === "mentioned" && item.detail?.by ? <span className="block text-xs text-(--cds-text-secondary)">{item.detail.by}님이 메모에서 언급했습니다.</span> : null}
                      {item.detail?.excerpt ? <span className="mt-0.5 block truncate text-xs text-(--cds-text-secondary)">{item.detail.excerpt}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
            {cursor ? (
              <div className="p-2">
                <Button kind="ghost" size="sm" onClick={() => void load(cursor)}>
                  더 보기
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** 저장소 알림 한 줄: "BE · acme/api · v1.4.0 운영 배포 실패". */
function repoNotice(detail: Item["detail"]) {
  if (!detail?.fullName) return "";
  const head = `${detail.label ?? ""} · ${detail.fullName}`;
  if (!detail.result) return head;
  const what = detail.kind === "rollback" ? "롤백" : "운영 배포";
  return `${head} · ${detail.version ?? detail.environment ?? ""} ${what} ${detail.result === "success" ? "성공" : "실패"}`.replace(/\s+/g, " ");
}
