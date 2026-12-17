"use client";

import { Button, InlineNotification, Search, Select, SelectItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, CHANNEL_NAMES, dateTime, failureText, STATUS_NAMES, STATUS_TAGS, TYPE_NAMES } from "@/lib/api";

type Item = {
  id: string;
  number: string;
  title: string;
  type: string;
  status: string;
  requester?: { name: string } | null;
  channel?: string;
  customer?: { id: string; name: string } | null;
  updatedAt: string;
};
type Page = { items: Item[]; nextCursor: string | null };

/** 티켓 목록. scope 에 따라 내 티켓(SCR-03), 고객사 전체, 담당자용 전체 목록이 된다. */
export function TicketList({ scope, basePath, scopes }: { scope: "mine" | "company" | "all"; basePath: string; scopes?: { value: string; label: string }[] }) {
  const [current, setCurrent] = useState<string>(scope);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const staff = current === "all";

  const load = useCallback(
    async (after: string | null) => {
      const params = new URLSearchParams({ scope: current });
      if (status) params.set("status", status);
      if (applied) params.set("query", applied);
      if (after) params.set("cursor", after);
      try {
        const page = await api<Page>("GET", `/tickets?${params}`);
        setItems((before) => (after ? [...before, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setState("ready");
      } catch (failure) {
        setError(failureText(failure));
        setState("error");
      }
    },
    [current, status, applied],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 조건이 바뀌면 목록을 다시 읽는다
    void load(null);
  }, [load]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <form
          className="min-w-64 flex-1"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setApplied(query.trim().length >= 2 ? query.trim() : "");
          }}
        >
          <Search id="query" labelText="검색" placeholder="제목 또는 번호 (2자 이상)" size="md" value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setApplied("")} />
        </form>
        {scopes ? (
          <div className="w-48">
          <Select id="scope" labelText="범위" size="md" value={current} onChange={(e) => setCurrent(e.target.value)}>
            {scopes.map((option) => (
              <SelectItem key={option.value} value={option.value} text={option.label} />
            ))}
          </Select>
          </div>
        ) : null}
        <div className="w-48">
        <Select id="status" labelText="상태" size="md" value={status} onChange={(e) => setStatus(e.target.value)}>
          <SelectItem value="" text="전체" />
          {Object.entries(STATUS_NAMES).map(([code, name]) => (
            <SelectItem key={code} value={code} text={name} />
          ))}
        </Select>
        </div>
      </div>
      {state === "error" ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      <Table aria-label="티켓 목록">
        <TableHead>
          <TableRow>
            <TableHeader>번호</TableHeader>
            <TableHeader>제목</TableHeader>
            <TableHeader>유형</TableHeader>
            <TableHeader>상태</TableHeader>
            {current !== "mine" ? <TableHeader>요청자</TableHeader> : null}
            {staff ? <TableHeader>고객사</TableHeader> : null}
            {staff ? <TableHeader>경로</TableHeader> : null}
            <TableHeader>최근 변경</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="whitespace-nowrap font-mono">{item.number}</TableCell>
              <TableCell>
                <Link className="cds--link" href={`${basePath}/${item.id}`}>
                  {item.title}
                </Link>
              </TableCell>
              <TableCell className="whitespace-nowrap">{TYPE_NAMES[item.type]}</TableCell>
              <TableCell>
                <Tag type={STATUS_TAGS[item.status]} size="sm">
                  {STATUS_NAMES[item.status]}
                </Tag>
              </TableCell>
              {current !== "mine" ? <TableCell>{item.requester?.name ?? "계정 없음"}</TableCell> : null}
              {staff ? <TableCell>{item.customer?.name ?? "—"}</TableCell> : null}
              {staff ? <TableCell>{CHANNEL_NAMES[item.channel ?? ""] ?? "—"}</TableCell> : null}
              <TableCell className="whitespace-nowrap">{dateTime(item.updatedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {state === "ready" && items.length === 0 ? (
        <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">
          {applied || status ? "조건에 맞는 티켓이 없습니다." : "아직 티켓이 없습니다."}
        </p>
      ) : null}
      {cursor ? (
        <div className="mt-4">
          <Button kind="tertiary" size="md" onClick={() => void load(cursor)}>
            더 보기
          </Button>
        </div>
      ) : null}
    </div>
  );
}
