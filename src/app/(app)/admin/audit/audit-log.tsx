"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { Button, InlineNotification, Select, SelectItem, SelectItemGroup, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextInput } from "@carbon/react";
import { useState } from "react";
import { ListLoading } from "@/components/list-state";
import { api, dateTime } from "@/lib/api";
import { AUDIT_ACTION_GROUPS, auditActionName } from "@/lib/audit-actions";
import { useCursorList } from "@/lib/use-cursor-list";

type Entry = {
  id: string;
  occurredAt: string;
  actor: { id: string; name: string } | null;
  via: string;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
};

const VIA: Record<string, string> = { web: "화면", api: "API", mcp: "MCP", system: "시스템", ops: "서버 명령" };
const show = (value: unknown) => (value === null || value === undefined ? "" : JSON.stringify(value));

export function AuditLog() {
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // 조건이 바뀌면 처음부터 다시 읽는다. 늦게 온 옛 응답은 버린다.
  const { items, nextCursor: cursor, loading, loadingMore, loaded, error, more } = useCursorList<Entry>(`${action}|${from}|${to}`, (after) => {
    const params = new URLSearchParams({ limit: "50" });
    if (action) params.set("action", action);
    // 날짜는 이 브라우저의 시간대로 그날의 시작과 끝을 뜻한다.
    if (from) params.set("from", new Date(`${from}T00:00:00`).toISOString());
    if (to) params.set("to", new Date(`${to}T23:59:59.999`).toISOString());
    if (after) params.set("cursor", after);
    return api<{ items: Entry[]; nextCursor: string | null }>("GET", `/admin/audit-logs?${params}`);
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <Select id="action" labelText="동작" size="md" value={action} onChange={(e) => setAction(e.target.value)}>
          <SelectItem value="" text="전체" />
          {AUDIT_ACTION_GROUPS.map((group) => (
            <SelectItemGroup key={group.label} label={group.label}>
              {Object.entries(group.actions).map(([code, name]) => (
                <SelectItem key={code} value={code} text={name} />
              ))}
            </SelectItemGroup>
          ))}
        </Select>
        <TextInput id="from" type="date" labelText="시작일" size="md" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextInput id="to" type="date" labelText="종료일" size="md" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      <ScrollableRegion label="변경 이력 가로 스크롤">
        <Table size="md" aria-label="변경 이력">
          <TableHead>
            <TableRow>
              <TableHeader>시각</TableHeader>
              <TableHeader>누가</TableHeader>
              <TableHeader>경로</TableHeader>
              <TableHeader>동작</TableHeader>
              <TableHeader>바뀐 내용</TableHeader>
              <TableHeader>사유</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="whitespace-nowrap">{dateTime(entry.occurredAt)}</TableCell>
                <TableCell>{entry.actor?.name ?? "시스템"}</TableCell>
                <TableCell>{VIA[entry.via] ?? entry.via}</TableCell>
                <TableCell className="whitespace-nowrap">{auditActionName(entry.action)}</TableCell>
                <TableCell className="max-w-md break-all font-mono text-xs">
                  {show(entry.before) ? <div className="text-(--cds-text-helper)">이전 {show(entry.before)}</div> : null}
                  {show(entry.after) ? <div>이후 {show(entry.after)}</div> : null}
                </TableCell>
                <TableCell>{entry.reason ?? ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ScrollableRegion>
      {loading && items.length === 0 ? <ListLoading /> : null}
      {loaded && !loading && items.length === 0 && !error ? <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">조건에 맞는 이력이 없습니다.</p> : null}
      {cursor ? (
        <div className="mt-4">
          <Button kind="tertiary" size="md" disabled={loading || loadingMore} onClick={() => void more()}>
            {loadingMore ? "불러오는 중…" : "더 보기"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
