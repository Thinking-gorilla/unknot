"use client";

import { Button, InlineNotification, Tag, TextInput } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Panel } from "@/components/ticket-detail";
import { api, ApiFailure, ARTICLE_STATUS_NAMES, ARTICLE_STATUS_TAGS, AUDIENCE_NAMES, failureText } from "@/lib/api";

type StaffLink = { id: string; slug: string; title: string; audience: string; status: string; linkedAt: string };
type CustomerLink = { slug: string; title: string };
type Hit = { id: string; title: string; audience: string; status: string };

/**
 * 티켓에 연결한 지식 문서(API 명세 20.5). 직원은 모든 연결 문서를 보고 문서를 찾아 연결·해제한다.
 * 고객에게는 게시된 공개 FAQ만 링크로 보여 준다(없으면 칸을 그리지 않는다).
 */
export function KnowledgeLinks({ ticketId, staff }: { ticketId: string; staff: boolean }) {
  return staff ? <StaffLinks ticketId={ticketId} /> : <CustomerLinks ticketId={ticketId} />;
}

function CustomerLinks({ ticketId }: { ticketId: string }) {
  const [items, setItems] = useState<CustomerLink[]>([]);
  useEffect(() => {
    api<CustomerLink[]>("GET", `/tickets/${ticketId}/knowledge-links`).then(
      (list) => setItems(Array.isArray(list) ? list : []),
      () => setItems([]),
    );
  }, [ticketId]);
  if (!items.length) return null;
  return (
    <Panel title="도움이 될 FAQ">
      <ul className="text-sm">
        {items.map((item) => (
          <li key={item.slug} className="py-1">
            <Link className="cds--link" href={`/portal/faq/${item.slug}`}>
              {item.title}
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function StaffLinks({ ticketId }: { ticketId: string }) {
  const [items, setItems] = useState<StaffLink[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<StaffLink[]>("GET", `/tickets/${ticketId}/knowledge-links`).then(
      (list) => setItems(list),
      (failure) => setError(failureText(failure)),
    );
  }, [ticketId]);

  const change = async (method: "PUT" | "DELETE", articleId: string) => {
    setBusy(true);
    setError("");
    try {
      setItems(await api<StaffLink[]>(method, `/tickets/${ticketId}/knowledge-links/${articleId}`));
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.status === 404 ? "문서나 티켓을 찾을 수 없습니다." : failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const search = async () => {
    setBusy(true);
    setError("");
    try {
      const page = await api<{ items: Hit[] }>("GET", `/knowledge-articles?limit=10&q=${encodeURIComponent(term.trim())}`);
      setHits(page.items);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const linked = new Set(items?.map((i) => i.id));

  return (
    <Panel
      title="지식 문서"
      actions={
        <Button kind="ghost" size="sm" onClick={() => setAdding((v) => !v)}>
          {adding ? "닫기" : "문서 연결"}
        </Button>
      }
    >
      {error ? <InlineNotification className="mb-2" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {items === null ? (
        error ? null : <p className="text-sm text-(--cds-text-secondary)">불러오는 중…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-(--cds-text-secondary)">연결한 문서가 없습니다. 답변에 쓴 FAQ나 처리 절차를 연결해 두세요.</p>
      ) : (
        <ul className="text-sm">
          {items.map((item) => (
            <li key={item.id} className="border-b border-(--cds-border-subtle-00) py-1.5 last:border-b-0">
              <div className="flex items-start justify-between gap-2">
                <Link className="cds--link min-w-0 break-words" href={`/ops/knowledge?article=${item.id}`}>
                  {item.title}
                </Link>
                <Button kind="ghost" size="sm" disabled={busy} onClick={() => void change("DELETE", item.id)}>
                  빼기
                </Button>
              </div>
              <div className="mt-0.5 flex flex-wrap gap-1">
                <Tag size="sm" type={item.audience === "public" ? "teal" : "warm-gray"}>
                  {AUDIENCE_NAMES[item.audience] ?? item.audience}
                </Tag>
                <Tag size="sm" type={ARTICLE_STATUS_TAGS[item.status] ?? "gray"}>
                  {ARTICLE_STATUS_NAMES[item.status] ?? item.status}
                </Tag>
              </div>
            </li>
          ))}
        </ul>
      )}
      {items?.some((i) => i.audience === "public" && i.status === "published") ? <p className="mt-2 text-xs text-(--cds-text-secondary)">게시된 공개 FAQ는 고객 화면에도 보입니다.</p> : null}
      {adding ? (
        <div className="mt-3 border-t border-app-border pt-3">
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (term.trim()) void search();
            }}
          >
            <div className="flex-1">
              <TextInput id="knowledge-search" size="sm" labelText="문서 찾기" placeholder="제목이나 본문의 말" value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
            <Button type="submit" kind="tertiary" size="sm" disabled={!term.trim() || busy}>
              찾기
            </Button>
          </form>
          {hits && hits.length === 0 ? <p className="mt-2 text-xs text-(--cds-text-secondary)">찾은 문서가 없습니다.</p> : null}
          {hits?.length ? (
            <ul className="mt-2 text-sm">
              {hits.map((hit) => (
                <li key={hit.id} className="flex items-center justify-between gap-2 py-1">
                  <span className="min-w-0 break-words">
                    {hit.title}
                    <span className="block text-xs text-(--cds-text-secondary)">
                      {AUDIENCE_NAMES[hit.audience] ?? hit.audience} · {ARTICLE_STATUS_NAMES[hit.status] ?? hit.status}
                    </span>
                  </span>
                  {linked.has(hit.id) ? (
                    <span className="text-xs text-(--cds-text-secondary)">연결됨</span>
                  ) : (
                    <Button kind="ghost" size="sm" disabled={busy} onClick={() => void change("PUT", hit.id)}>
                      연결
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
