"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { Button, InlineNotification, Select, SelectItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextInput } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import { api, dateTime, failureText } from "@/lib/api";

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

const ACTIONS: Record<string, string> = {
  "admin.bootstrapped": "첫 관리자 생성",
  "admin.recovered": "관리자 복구",
  "api_token.created": "토큰 발급",
  "api_token.revoked": "토큰 폐기",
  "auth.login_locked": "로그인 차단",
  "auth.login_succeeded": "로그인",
  "auth.logout": "로그아웃",
  "auth.password_changed": "비밀번호 변경",
  "auth.password_reset_completed": "비밀번호 재설정",
  "auth.password_reset_requested": "비밀번호 재설정 요청",
  "customer.created": "고객사 생성",
  "customer.updated": "고객사 변경",
  "invitation.accepted": "초대 수락",
  "invitation.created": "초대",
  "invitation.resent": "초대 재발송",
  "invitation.revoked": "초대 취소",
  "organization.updated": "조직 설정 변경",
  "project.created": "프로젝트 생성",
  "project.updated": "프로젝트 변경",
  "request_form.created": "공개 양식 생성",
  "request_form.updated": "공개 양식 변경",
  "service_account.created": "서비스 계정 생성",
  "ticket.created": "티켓 접수",
  "user.customer_access_changed": "조회 범위 변경",
  "user.registered": "사용자 등록",
  "user.role_changed": "역할 변경",
  "user.status_changed": "계정 상태 변경",
  "widget.configured": "위젯 설정",
};
const VIA: Record<string, string> = { web: "화면", api: "API", mcp: "MCP", system: "시스템", ops: "서버 명령" };
const show = (value: unknown) => (value === null || value === undefined ? "" : JSON.stringify(value));

export function AuditLog() {
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [items, setItems] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(
    async (after: string | null) => {
      const params = new URLSearchParams({ limit: "50" });
      if (action) params.set("action", action);
      // 날짜는 이 브라우저의 시간대로 그날의 시작과 끝을 뜻한다.
      if (from) params.set("from", new Date(`${from}T00:00:00`).toISOString());
      if (to) params.set("to", new Date(`${to}T23:59:59.999`).toISOString());
      if (after) params.set("cursor", after);
      try {
        const page = await api<{ items: Entry[]; nextCursor: string | null }>("GET", `/admin/audit-logs?${params}`);
        setItems((before) => (after ? [...before, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setError("");
      } catch (failure) {
        setError(failureText(failure));
      }
      setLoaded(true);
    },
    [action, from, to],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 조건이 바뀌면 다시 읽는다
    void load(null);
  }, [load]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <Select id="action" labelText="동작" size="md" value={action} onChange={(e) => setAction(e.target.value)}>
          <SelectItem value="" text="전체" />
          {Object.entries(ACTIONS).map(([code, name]) => (
            <SelectItem key={code} value={code} text={name} />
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
                <TableCell className="whitespace-nowrap">{ACTIONS[entry.action] ?? entry.action}</TableCell>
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
      {loaded && items.length === 0 && !error ? <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">조건에 맞는 이력이 없습니다.</p> : null}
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
