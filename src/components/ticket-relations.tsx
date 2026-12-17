"use client";

import { Button, InlineNotification, RadioButton, RadioButtonGroup, Tag, TextInput } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, failureText, STATUS_NAMES, STATUS_TAGS } from "@/lib/api";

type RelTicket = { id: string; number: string; title: string; status: string; customer: { name: string } | null };
type Rel = { relationId: string; ticket: RelTicket; createdAt: string };
export type Relations = { primary: Rel | null; duplicates: Rel[]; related: Rel[]; hidden: number };
type Hit = { id: string; number: string; title: string; status: string };

/** 관련·중복 관계(API 명세 22.1). 티켓이 바뀔 때(version) 다시 읽는다. */
export function useRelations(ticketId: string, version: number) {
  const [relations, setRelations] = useState<Relations | null>(null);
  const reload = useCallback(() => api<Relations>("GET", `/tickets/${ticketId}/relations`).then(setRelations, () => undefined), [ticketId]);
  useEffect(() => {
    void reload();
  }, [reload, version]);
  return { relations, setRelations, reload };
}

const relationError = (failure: unknown) => {
  if (failure instanceof ApiFailure) {
    const code = failure.fieldCode("targetId");
    if (code === "DUPLICATE") return "이미 이 티켓과 연결돼 있습니다.";
    if (code === "NOT_ALLOWED")
      return "만들 수 없는 연결입니다. 자기 자신이거나, 이미 대표가 있거나, 대표·중복이 이어지거나 돌아오는 연결(연쇄·순환)은 만들 수 없습니다.";
    if (failure.status === 404) return "볼 수 없거나 없는 티켓입니다.";
    if (failure.code === "TRANSFER_PENDING") return "이 티켓의 GitHub 이관이 진행 중이라 중복으로 묶을 수 없습니다. 이관이 끝난 뒤 다시 시도하세요.";
  }
  return failureText(failure);
};

function Row({ rel, onRemove, busy, label }: { rel: Rel; onRemove(): void; busy: boolean; label?: string }) {
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-2 last:border-b-0">
      {label ? (
        <Tag size="sm" type="purple">
          {label}
        </Tag>
      ) : null}
      <span className="font-mono text-sm">{rel.ticket.number}</span>
      <Link className="cds--link min-w-0 flex-1 break-words text-sm" href={`/ops/tickets/${rel.ticket.id}`}>
        {rel.ticket.title}
      </Link>
      <Tag size="sm" type={STATUS_TAGS[rel.ticket.status] ?? "gray"}>
        {STATUS_NAMES[rel.ticket.status] ?? rel.ticket.status}
      </Tag>
      {rel.ticket.customer ? <span className="text-xs text-(--cds-text-secondary)">{rel.ticket.customer.name}</span> : null}
      <Button kind="ghost" size="sm" disabled={busy} onClick={onRemove}>
        빼기
      </Button>
    </li>
  );
}

/**
 * SCR-13 관련·중복 티켓. 중복은 이 티켓 → 대표 한 방향이다.
 * 대화·첨부·권한은 티켓마다 그대로이고, 자동으로 종료하지 않는다(코드·상태 정의서 18.1).
 */
export function RelationsSection({
  ticketId,
  number,
  relations,
  setRelations,
  onChanged,
}: {
  ticketId: string;
  number: string;
  relations: Relations | null;
  setRelations(next: Relations): void;
  onChanged(text: string): void;
}) {
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [kind, setKind] = useState<"related" | "duplicate">("related");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const search = async () => {
    setBusy(true);
    setError("");
    try {
      const page = await api<{ items: Hit[] }>("GET", `/tickets?scope=all&limit=10&query=${encodeURIComponent(term.trim())}`);
      setHits(page.items.filter((t) => t.id !== ticketId));
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.fieldCode("query") === "TOO_SHORT" ? "두 글자 이상 적어 주세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const add = async (target: Hit) => {
    setBusy(true);
    setError("");
    try {
      setRelations(await api<Relations>("POST", `/tickets/${ticketId}/relations`, { body: { kind, targetId: target.id } }));
      setHits(null);
      setTerm("");
      onChanged(kind === "duplicate" ? `${target.number} 티켓을 대표로 지정했습니다. 새 이관은 대표 티켓에서 합니다.` : `${target.number} 티켓을 관련 티켓으로 연결했습니다.`);
    } catch (failure) {
      setError(relationError(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (rel: Rel) => {
    setBusy(true);
    setError("");
    try {
      await api("DELETE", `/tickets/${ticketId}/relations/${rel.relationId}`);
      onChanged(`${rel.ticket.number} 티켓과의 연결을 뺐습니다.`);
    } catch (failure) {
      setError(relationError(failure));
    } finally {
      setBusy(false);
    }
  };

  const empty = relations && !relations.primary && !relations.duplicates.length && !relations.related.length;
  const linkedIds = new Set([relations?.primary, ...(relations?.duplicates ?? []), ...(relations?.related ?? [])].filter(Boolean).map((r) => r!.ticket.id));

  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">관련·중복 티켓</h2>
        <Button kind="tertiary" size="md" onClick={() => setAdding((v) => !v)}>
          {adding ? "닫기" : "티켓 연결"}
        </Button>
      </div>
      {error ? <InlineNotification className="mb-3" kind="error" lowContrast title={error} role="alert" onCloseButtonClick={() => setError("")} /> : null}
      {relations === null ? (
        <p className="text-sm text-(--cds-text-secondary)">불러오는 중…</p>
      ) : (
        <>
          {relations.primary ? (
            <div className="mb-3 border-l-4 border-app-pending-border bg-app-pending-tint p-3 text-sm">
              <p className="font-semibold">
                같은 문제의 중복 티켓입니다. 대표는{" "}
                <Link className="cds--link" href={`/ops/tickets/${relations.primary.ticket.id}`}>
                  {relations.primary.ticket.number}
                </Link>
                입니다.
              </p>
              <p className="mt-1 text-(--cds-text-secondary)">GitHub 이관은 대표 티켓에서 합니다. 이 티켓의 대화와 안내는 따로 이어집니다.</p>
            </div>
          ) : null}
          {empty && !relations.hidden ? <p className="text-sm text-(--cds-text-secondary)">연결한 티켓이 없습니다. 같은 문제로 들어온 요청이면 대표를 지정해 이관을 한곳에서 하세요.</p> : null}
          <ul>
            {relations.primary ? <Row rel={relations.primary} label="대표" busy={busy} onRemove={() => void remove(relations.primary!)} /> : null}
            {relations.duplicates.map((rel) => (
              <Row key={rel.relationId} rel={rel} label="중복" busy={busy} onRemove={() => void remove(rel)} />
            ))}
            {relations.related.map((rel) => (
              <Row key={rel.relationId} rel={rel} label="관련" busy={busy} onRemove={() => void remove(rel)} />
            ))}
          </ul>
          {relations.duplicates.length ? <p className="mt-2 text-xs text-(--cds-text-secondary)">이 티켓이 대표입니다. 중복 티켓의 이관도 여기서 합니다.</p> : null}
          {relations.hidden ? <p className="mt-2 text-sm text-(--cds-text-secondary)">권한 밖 연결 {relations.hidden}건 · 내가 볼 수 없는 고객사의 티켓과도 연결돼 있습니다.</p> : null}
        </>
      )}
      {adding ? (
        <div className="mt-4 border border-(--cds-border-subtle-00) p-4">
          <RadioButtonGroup legendText="연결 방식" name="relation-kind" valueSelected={kind} onChange={(value) => setKind(value === "duplicate" ? "duplicate" : "related")}>
            <RadioButton id="relation-related" labelText="관련 티켓" value="related" />
            <RadioButton id="relation-duplicate" labelText={`같은 문제 (고른 티켓이 대표, ${number} 티켓은 중복)`} value="duplicate" />
          </RadioButtonGroup>
          <form
            className="mt-3 flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (term.trim()) void search();
            }}
          >
            <div className="flex-1">
              <TextInput id="relation-search" labelText="티켓 찾기" placeholder="제목이나 번호 (2자 이상)" value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
            <Button type="submit" kind="tertiary" size="md" disabled={!term.trim() || busy}>
              찾기
            </Button>
          </form>
          {hits?.length === 0 ? <p className="mt-2 text-sm text-(--cds-text-secondary)">찾은 티켓이 없습니다.</p> : null}
          {hits?.length ? (
            <ul className="mt-2">
              {hits.map((hit) => (
                <li key={hit.id} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5 text-sm">
                  <span className="font-mono">{hit.number}</span>
                  <span className="min-w-0 flex-1 break-words">{hit.title}</span>
                  <Tag size="sm" type={STATUS_TAGS[hit.status] ?? "gray"}>
                    {STATUS_NAMES[hit.status] ?? hit.status}
                  </Tag>
                  {linkedIds.has(hit.id) ? (
                    <span className="text-xs text-(--cds-text-secondary)">연결됨</span>
                  ) : (
                    <Button kind="ghost" size="sm" disabled={busy} onClick={() => void add(hit)}>
                      {kind === "duplicate" ? "대표로 지정" : "연결"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
