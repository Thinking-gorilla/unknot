"use client";

import {
  Button, InlineLoading, InlineNotification, Modal, RadioButton, RadioButtonGroup, Select, SelectItem, SkeletonText, Stack, Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow, Tag, TextArea, TextInput,
} from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  api, ApiFailure, AUTH_RESULT_NAMES, AUTO_KIND_NAMES, dateTime, failureText, fieldText, HOLD_REASON_NAMES, INBOUND_STATUS_NAMES, INBOUND_STATUS_TAGS, STATUS_NAMES,
} from "@/lib/api";

// ── 응답 모양(API 명세 17.3) ────────────────────────────────────

type Delivery = {
  id: string;
  mailbox: { id: string; address: string };
  messageId: string;
  from: { email: string; name: string | null };
  subject: string | null;
  status: string;
  holdReason: string | null;
  authResult: string;
  autoKind: string | null;
  ticket: { id: string; number: string; title: string } | null;
  attempts: number;
  receivedAt: string;
  processedAt: string | null;
  review: { by: { name: string }; at: string; note: string | null } | null;
  body?: string;
  attachments?: { name: string; contentType: string; size: number }[];
};
type Mailbox = { id: string; address: string };
type TicketHit = { id: string; number: string; title: string; status: string };

const STATUS_ORDER = ["held", "received", "ticket_created", "reply_added", "ignored"];

/** 보류 사유마다 관리자가 먼저 볼 것. */
const HOLD_HINT: Record<string, string> = {
  auth_failed: "발신 도메인 인증(SPF·DKIM·DMARC)이 실패했습니다. 위조 메일일 수 있으니 보낸 사람을 확인한 뒤에만 처리하세요.",
  token_invalid: "회신 주소의 토큰에 맞는 티켓이 없습니다. 내용을 보고 맞는 티켓에 붙이거나 새로 접수하세요.",
  token_expired: "종료된 지 30일이 지난 티켓의 답장입니다. 새로 접수하는 것이 보통입니다.",
  ticket_closed: "종료된 티켓의 답장입니다. 티켓을 다시 열고 다시 대조하거나, 새로 접수하세요.",
  sender_mismatch: "티켓의 요청자·참여자가 아닌 주소에서 온 답장입니다. 같은 사람이 맞으면 티켓에 붙이세요.",
  sender_not_allowed: "이 메일함이 새 접수를 받지 않는 발신자입니다. 계정·메일함 설정을 고친 뒤 다시 대조하세요.",
  no_reference: "답장 머리글은 있지만 회신 토큰이 없습니다. 맞는 티켓을 찾아 붙이거나 새로 접수하세요.",
  rate_limited: "같은 주소에서 짧은 시간에 접수가 몰렸습니다. 스팸이 아닌지 확인하세요.",
};

const ACTIONS = [
  ["retry", "다시 대조", "계정·메일함 설정을 고친 뒤 처음 규칙부터 다시 맞춰 봅니다."],
  ["attach", "티켓에 붙이기", "확인한 티켓에 공개 답변으로 붙입니다. 종료된 티켓에는 붙일 수 없습니다."],
  ["create", "새로 접수", "답장 여부와 상관없이 새 티켓으로 만듭니다. 발신자 규칙은 그대로 적용합니다."],
  ["dismiss", "무시", "처리하지 않고 끝냅니다(무시 상태)."],
] as const;
type Action = (typeof ACTIONS)[number][0];

const sizeText = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)}MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)}KB` : `${bytes}B`);

function StatusTag({ item }: { item: Delivery }) {
  return (
    <Tag size="sm" type={INBOUND_STATUS_TAGS[item.status] ?? "gray"}>
      {INBOUND_STATUS_NAMES[item.status] ?? item.status}
    </Tag>
  );
}

export function EmailDeliveries({ initialStatus, initialMailbox, initialOpen }: { initialStatus: string; initialMailbox: string; initialOpen: string }) {
  const [status, setStatus] = useState(initialStatus);
  const [mailbox, setMailbox] = useState(initialMailbox);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [items, setItems] = useState<Delivery[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [openId, setOpenId] = useState(initialOpen);

  useEffect(() => {
    api<Mailbox[] | { items: Mailbox[] }>("GET", "/admin/mailboxes").then(
      (list) => setMailboxes(Array.isArray(list) ? list : list.items),
      () => setMailboxes([]),
    );
  }, []);

  const query = useCallback(
    (after?: string | null) => {
      const params = new URLSearchParams({ limit: "50" });
      if (status) params.set("status", status);
      if (mailbox) params.set("mailbox", mailbox);
      if (after) params.set("cursor", after);
      return api<{ items: Delivery[]; nextCursor: string | null }>("GET", `/admin/email-deliveries?${params}`);
    },
    [status, mailbox],
  );

  const load = useCallback(
    () =>
      query().then(
        (page) => {
          setItems(page.items);
          setCursor(page.nextCursor);
          setError("");
        },
        (failure) => setError(failureText(failure)),
      ),
    [query],
  );

  useEffect(() => {
    void load();
    // 거르기는 주소에 남겨 운영 점검의 링크와 새로고침에서 그대로 열리게 한다.
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (mailbox) params.set("mailbox", mailbox);
    window.history.replaceState(null, "", `/admin/email-deliveries${params.size ? `?${params}` : ""}`);
  }, [load, status, mailbox]);

  async function loadMore() {
    setMore(true);
    try {
      const page = await query(cursor);
      setItems((current) => [...(current ?? []), ...page.items]);
      setCursor(page.nextCursor);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  }

  const replace = (next: Delivery) => setItems((current) => current?.map((item) => (item.id === next.id ? { ...item, ...next } : item)) ?? null);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-48">
          <Select id="inbound-status" labelText="상태" size="md" value={status} onChange={(e) => setStatus(e.target.value)}>
            <SelectItem value="" text="전체" />
            {STATUS_ORDER.map((code) => (
              <SelectItem key={code} value={code} text={INBOUND_STATUS_NAMES[code]} />
            ))}
          </Select>
        </div>
        <div className="w-72">
          <Select id="inbound-mailbox" labelText="메일함" size="md" value={mailbox} onChange={(e) => setMailbox(e.target.value)}>
            <SelectItem value="" text="전체" />
            {mailboxes.map((m) => (
              <SelectItem key={m.id} value={m.id} text={m.address} />
            ))}
          </Select>
        </div>
        <Button size="md" kind="tertiary" onClick={() => void load()}>
          새로 읽기
        </Button>
        <Link className="cds--link ml-auto text-sm" href="/admin/settings?tab=mailboxes">
          수신 메일함 설정
        </Link>
      </div>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      {!items ? (
        error ? null : <SkeletonText paragraph lineCount={6} />
      ) : items.length === 0 ? (
        <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">{status || mailbox ? "조건에 맞는 메일이 없습니다." : "아직 받은 메일이 없습니다."}</p>
      ) : (
        <Table size="md" aria-label="수신 기록">
          <TableHead>
            <TableRow>
              <TableHeader>받은 시각</TableHeader>
              <TableHeader>보낸 사람</TableHeader>
              <TableHeader>제목</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>티켓</TableHeader>
              <TableHeader>시도</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="whitespace-nowrap">{dateTime(item.receivedAt)}</TableCell>
                <TableCell className="break-all">
                  {item.from.name ? `${item.from.name} ` : ""}
                  <span className="text-(--cds-text-secondary)">&lt;{item.from.email}&gt;</span>
                  <span className="block text-xs text-(--cds-text-helper)">→ {item.mailbox.address}</span>
                </TableCell>
                <TableCell className="break-words">
                  <button type="button" className="cds--link text-left" onClick={() => setOpenId(item.id)}>
                    {item.subject || "(제목 없음)"}
                  </button>
                </TableCell>
                <TableCell>
                  <StatusTag item={item} />
                  {item.holdReason ? <span className="mt-1 block text-xs text-app-danger-emphasis">{HOLD_REASON_NAMES[item.holdReason] ?? item.holdReason}</span> : null}
                  {item.autoKind ? <span className="mt-1 block text-xs text-(--cds-text-helper)">{AUTO_KIND_NAMES[item.autoKind] ?? item.autoKind}</span> : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {item.ticket ? (
                    <Link className="cds--link font-mono" href={`/ops/tickets/${item.ticket.id}`}>
                      {item.ticket.number}
                    </Link>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>{item.attempts}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {cursor ? (
        <div className="mt-4">
          {more ? (
            <InlineLoading description="더 읽는 중" />
          ) : (
            <Button kind="ghost" size="md" onClick={() => void loadMore()}>
              더 보기
            </Button>
          )}
        </div>
      ) : null}
      {openId ? (
        <DeliveryDetail
          id={openId}
          onClose={() => setOpenId("")}
          onChange={(next) => {
            replace(next);
            // 보류만 보는 중이면 처리한 메일은 목록에서 빠진다.
            if (status && next.status !== status) void load();
          }}
        />
      ) : null}
    </div>
  );
}

// ── 상세와 재처리 ───────────────────────────────────────────────

function DeliveryDetail({ id, onClose, onChange }: { id: string; onClose(): void; onChange(next: Delivery): void }) {
  const [item, setItem] = useState<Delivery | null>(null);
  const [error, setError] = useState("");
  const [action, setAction] = useState<Action | "">("");
  const [reason, setReason] = useState("");
  const [ticket, setTicket] = useState<TicketHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "success" | "error" | "warning"; text: string } | null>(null);

  const load = useCallback(
    () =>
      api<Delivery>("GET", `/admin/email-deliveries/${id}`).then(
        (next) => {
          setItem(next);
          setError("");
        },
        (failure) => setError(failure instanceof ApiFailure && failure.status === 404 ? "수신 기록을 찾을 수 없습니다." : failureText(failure)),
      ),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const needsReason = action !== "" && action !== "retry";
  const ready = action !== "" && (!needsReason || reason.trim().length > 0) && (action !== "attach" || !!ticket);

  async function submit() {
    if (!item || !action) return;
    setBusy(true);
    setNote(null);
    const body = { action, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(action === "attach" && ticket ? { ticketId: ticket.id } : {}) };
    try {
      const next = await api<Delivery>("POST", `/admin/email-deliveries/${item.id}/reprocess`, { body });
      const merged = { ...item, ...next };
      setItem(merged);
      onChange(merged);
      setAction("");
      setReason("");
      setTicket(null);
      setNote(
        merged.status === "held"
          ? { kind: "warning", text: `다시 보류되었습니다: ${HOLD_REASON_NAMES[merged.holdReason ?? ""] ?? merged.holdReason}` }
          : { kind: "success", text: `처리했습니다: ${INBOUND_STATUS_NAMES[merged.status] ?? merged.status}${merged.ticket ? ` · ${merged.ticket.number}` : ""}` },
      );
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "TICKET_CLOSED") {
        setNote({ kind: "error", text: "종료된 티켓에는 붙일 수 없습니다. 티켓을 다시 열거나 새로 접수하세요." });
      } else if (failure instanceof ApiFailure && failure.status === 409) {
        setNote({ kind: "warning", text: "이미 다른 사람이 처리한 메일입니다. 최신 내용을 다시 읽었습니다." });
        setAction("");
        await load();
      } else {
        const fields = failure instanceof ApiFailure ? failure.fields.map((f) => (f.field === "ticketId" ? "고를 수 없는 티켓입니다." : fieldText(f.code))).join(" ") : "";
        setNote({ kind: "error", text: `${failureText(failure)}${fields ? ` (${fields})` : ""}` });
      }
    } finally {
      setBusy(false);
    }
  }

  const held = item?.status === "held";
  return (
    <Modal
      open
      size="lg"
      modalHeading={item?.subject || "(제목 없음)"}
      modalLabel="수신 기록"
      primaryButtonText={held ? (busy ? "처리 중…" : "처리") : "닫기"}
      secondaryButtonText={held ? "닫기" : undefined}
      primaryButtonDisabled={held ? !ready || busy : false}
      onRequestClose={onClose}
      onRequestSubmit={() => (held ? void submit() : onClose())}
      preventCloseOnClickOutside
    >
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!item && !error ? <SkeletonText paragraph lineCount={6} /> : null}
      {item ? (
        <Stack gap={5}>
          {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <StatusTag item={item} />
            {item.holdReason ? <span className="font-semibold text-app-danger-emphasis">{HOLD_REASON_NAMES[item.holdReason] ?? item.holdReason}</span> : null}
            {item.ticket ? (
              <Link className="cds--link" href={`/ops/tickets/${item.ticket.id}`}>
                <span className="font-mono">{item.ticket.number}</span> {item.ticket.title}
              </Link>
            ) : null}
          </div>
          {held && item.holdReason && HOLD_HINT[item.holdReason] ? <p className="text-sm text-(--cds-text-secondary)">{HOLD_HINT[item.holdReason]}</p> : null}
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {(
              [
                ["보낸 사람", `${item.from.name ? `${item.from.name} ` : ""}<${item.from.email}>`],
                ["받은 메일함", item.mailbox.address],
                ["받은 시각", dateTime(item.receivedAt)],
                ["처리 시각", dateTime(item.processedAt)],
                ["발신 인증", AUTH_RESULT_NAMES[item.authResult] ?? item.authResult],
                ["자동 메일", item.autoKind ? (AUTO_KIND_NAMES[item.autoKind] ?? item.autoKind) : "아님"],
                ["처리 시도", `${item.attempts}회`],
                ["Message-ID", item.messageId],
              ] as [string, string][]
            ).map(([label, value]) => (
              <div key={label} className="py-1">
                <dt className="text-xs text-(--cds-text-helper)">{label}</dt>
                <dd className={`break-all ${label === "Message-ID" ? "font-mono text-xs" : ""}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {item.review ? (
            <p className="text-sm">
              <span className="text-(--cds-text-helper)">검토</span> {item.review.by.name} · {dateTime(item.review.at)}
              {item.review.note ? ` · ${item.review.note}` : ""}
            </p>
          ) : null}
          <section>
            <h3 className="mb-1 text-sm font-semibold">본문</h3>
            <p className="max-h-72 overflow-auto whitespace-pre-wrap break-words border border-(--cds-border-subtle-00) bg-app-surface-muted p-3 text-sm">{item.body || "(본문 없음)"}</p>
            <p className="mt-1 text-xs text-(--cds-text-helper)">인용한 이전 메일은 잘라 내고 저장합니다.</p>
          </section>
          {item.attachments?.length ? (
            <section>
              <h3 className="mb-1 text-sm font-semibold">첨부 {item.attachments.length}개 · 티켓에 붙이지 않음</h3>
              <ul className="text-sm">
                {item.attachments.map((file, index) => (
                  <li key={`${file.name}-${index}`}>
                    {file.name} <span className="text-(--cds-text-helper)">· {file.contentType} · {sizeText(file.size)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-(--cds-text-helper)">메일 첨부는 이름·형식·크기만 기록합니다. 필요하면 요청자에게 포털에서 올려 달라고 하세요.</p>
            </section>
          ) : null}
          {held ? (
            <section className="border-t border-(--cds-border-subtle-00) pt-4">
              <h3 className="mb-2 text-sm font-semibold">다시 처리</h3>
              <RadioButtonGroup legendText="처리 방법" name="reprocess-action" orientation="vertical" valueSelected={action} onChange={(value) => setAction(String(value) as Action)}>
                {ACTIONS.map(([code, label, help]) => (
                  <RadioButton key={code} id={`reprocess-${code}`} value={code} labelText={`${label} — ${help}`} />
                ))}
              </RadioButtonGroup>
              {action === "attach" ? <TicketPicker selected={ticket} onSelect={setTicket} suggested={item.ticket} /> : null}
              {action ? (
                <TextArea
                  className="mt-4"
                  id="reprocess-reason"
                  labelText={needsReason ? "사유" : "사유 (선택)"}
                  helperText="수신 기록과 변경 이력에 남습니다."
                  rows={2}
                  maxCount={500}
                  enableCounter
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              ) : null}
            </section>
          ) : null}
        </Stack>
      ) : null}
    </Modal>
  );
}

/** 붙일 티켓 찾기. 번호(TKT-12) 또는 제목 일부로 찾는다. 종료된 티켓은 고를 수 없다. */
function TicketPicker({ selected, onSelect, suggested }: { selected: TicketHit | null; onSelect(ticket: TicketHit | null): void; suggested: Delivery["ticket"] }) {
  const [term, setTerm] = useState(suggested?.number ?? "");
  const [hits, setHits] = useState<TicketHit[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function search() {
    setBusy(true);
    setError("");
    try {
      const page = await api<{ items: TicketHit[] }>("GET", `/tickets?scope=all&limit=10&query=${encodeURIComponent(term.trim())}`);
      setHits(page.items);
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.fieldCode("query") === "TOO_SHORT" ? "두 글자 이상 입력하세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextInput
            id="reprocess-ticket"
            labelText="붙일 티켓"
            placeholder="TKT-12 또는 제목 일부"
            value={term}
            invalid={!!error}
            invalidText={error}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void search();
              }
            }}
          />
        </div>
        <Button kind="tertiary" size="md" disabled={term.trim().length < 2 || busy} onClick={() => void search()}>
          찾기
        </Button>
      </div>
      {hits && hits.length === 0 ? <p className="mt-2 text-sm text-(--cds-text-secondary)">찾은 티켓이 없습니다.</p> : null}
      {hits?.length ? (
        <RadioButtonGroup className="mt-2" legendText="티켓 고르기" name="reprocess-ticket-pick" orientation="vertical" valueSelected={selected?.id ?? ""} onChange={(value) => onSelect(hits.find((hit) => hit.id === value) ?? null)}>
          {hits.map((hit) => (
            <RadioButton
              key={hit.id}
              id={`pick-${hit.id}`}
              value={hit.id}
              disabled={hit.status === "closed"}
              labelText={`${hit.number} ${hit.title} · ${STATUS_NAMES[hit.status] ?? hit.status}${hit.status === "closed" ? " (종료라 고를 수 없음)" : ""}`}
            />
          ))}
        </RadioButtonGroup>
      ) : null}
    </div>
  );
}
