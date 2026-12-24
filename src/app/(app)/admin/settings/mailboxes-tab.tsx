"use client";

import { Button, CodeSnippet, InlineNotification, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText } from "@/lib/api";
import { Empty, Toolbar, useAction, type Guard, type Named } from "./settings-kit";

// ── 수신 메일함 (API 명세 17.2) ─────────────────────────────────

type Mailbox = { id: string; address: string; customer: Named | null; acceptGuests: boolean; isActive: boolean; webhookUrl: string; createdAt: string };
type MailboxForm = { address: string; customerId: string; acceptGuests: boolean; isActive: boolean };
/** 만들거나 바꾼 직후 한 번만 보여 주는 비밀값. */
type Secret = { address: string; webhookUrl: string; secret: string; rotated: boolean };

export function MailboxesTab({ customers, guarded }: { customers: Named[]; guarded: Guard }) {
  const [items, setItems] = useState<Mailbox[] | null>(null);
  const { run, banner } = useAction();
  const [create, setCreate] = useState<MailboxForm | null>(null);
  const [edit, setEdit] = useState<{ mailbox: Mailbox; form: MailboxForm } | null>(null);
  const [rotate, setRotate] = useState<Mailbox | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [addressError, setAddressError] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => api<Mailbox[] | { items: Mailbox[] }>("GET", "/admin/mailboxes").then((list) => setItems(Array.isArray(list) ? list : list.items), () => setItems([])), []);
  useEffect(() => {
    void reload();
  }, [reload]);

  // 고객사 고르기. 비활성 고객사가 이미 연결돼 있으면 선택지에 남긴다.
  const customerChoices = (current: Named | null) => (current && !customers.some((c) => c.id === current.id) ? [...customers, { ...current, name: `${current.name} (비활성)` }] : customers);
  const customerSelect = (id: string, form: MailboxForm, set: (form: MailboxForm) => void, current: Named | null) => (
    <Select
      id={id}
      labelText="고객사"
      helperText="고르면 그 고객사의 계정과 계정 없는 요청자만 접수합니다. 비워 두면 조직의 모든 고객 계정을 받습니다."
      value={form.customerId}
      onChange={(e) => set({ ...form, customerId: e.target.value })}
    >
      <SelectItem value="" text="고객사 없음 (조직 전체)" />
      {customerChoices(current).map((c) => (
        <SelectItem key={c.id} value={c.id} text={c.name} />
      ))}
    </Select>
  );
  const guestToggle = (id: string, form: MailboxForm, set: (form: MailboxForm) => void) => (
    <Toggle
      id={id}
      labelText="계정 없는 발신자"
      labelA="받지 않음 (보류)"
      labelB="새 접수로 받음"
      toggled={form.acceptGuests}
      onToggle={(checked) => set({ ...form, acceptGuests: checked })}
    />
  );

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        고객이 보낸 메일을 티켓으로 받습니다. 메일 공급자(수신 웹훅)가 아래 웹훅 주소로 메일을 넘기고, 비밀값으로 서명합니다. 답장은 회신 주소의 토큰으로 원래 티켓에 붙고, 맞지 않는 메일은 보류해{" "}
        <Link className="cds--link" href="/admin/email-deliveries?status=held">
          수신 기록
        </Link>
        에서 다시 처리합니다.
      </p>
      {secret ? (
        <div className="mb-6 max-w-3xl">
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title={secret.rotated ? `${secret.address}의 비밀값을 바꿨습니다.` : `${secret.address} 메일함을 만들었습니다.`}
            subtitle={`비밀값은 지금 한 번만 보여 줍니다. 메일 공급자의 웹훅 서명 설정에 바로 넣으세요.${secret.rotated ? " 이전 비밀값으로 서명한 메일은 지금부터 거절합니다." : ""}`}
          />
          <p className="mb-1 mt-3 text-xs text-(--cds-text-secondary)">비밀값</p>
          <CodeSnippet type="single" feedback="복사했습니다" aria-label="비밀값 복사">
            {secret.secret}
          </CodeSnippet>
          <p className="mb-1 mt-3 text-xs text-(--cds-text-secondary)">웹훅 주소</p>
          <CodeSnippet type="single" feedback="복사했습니다" aria-label="웹훅 주소 복사">
            {secret.webhookUrl}
          </CodeSnippet>
          <Button className="mt-3" kind="tertiary" size="sm" onClick={() => setSecret(null)}>
            보관했습니다
          </Button>
        </div>
      ) : null}
      <Toolbar>
        <Button
          size="md"
          onClick={() => {
            setAddressError("");
            setCreate({ address: "", customerId: "", acceptGuests: false, isActive: true });
          }}
        >
          메일함 추가
        </Button>
      </Toolbar>
      {items && items.length === 0 ? <Empty text="수신 메일함이 없습니다. 메일함을 추가하면 메일로도 접수할 수 있습니다." /> : null}
      {items?.length ? (
        <Table size="md" aria-label="수신 메일함">
          <TableHead>
            <TableRow>
              <TableHeader>주소</TableHeader>
              <TableHeader>고객사</TableHeader>
              <TableHeader>계정 없는 발신자</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>웹훅 주소</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((mailbox) => (
              <TableRow key={mailbox.id}>
                <TableCell className="break-all">
                  {mailbox.address}
                  <span className="block text-xs text-(--cds-text-helper)">만든 날 {dateTime(mailbox.createdAt)}</span>
                </TableCell>
                <TableCell>{mailbox.customer?.name ?? <span className="text-(--cds-text-helper)">조직 전체</span>}</TableCell>
                <TableCell>{mailbox.acceptGuests ? "새 접수로 받음" : "보류"}</TableCell>
                <TableCell>
                  <Tag size="sm" type={mailbox.isActive ? "green" : "gray"}>
                    {mailbox.isActive ? "받는 중" : "꺼짐"}
                  </Tag>
                </TableCell>
                <TableCell className="max-w-xs">
                  <CodeSnippet type="single" feedback="복사했습니다" aria-label={`${mailbox.address} 웹훅 주소 복사`}>
                    {mailbox.webhookUrl}
                  </CodeSnippet>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => setEdit({ mailbox, form: { address: mailbox.address, customerId: mailbox.customer?.id ?? "", acceptGuests: mailbox.acceptGuests, isActive: mailbox.isActive } })}
                  >
                    설정
                  </Button>
                  <Button kind="ghost" size="sm" onClick={() => setRotate(mailbox)}>
                    비밀값 바꾸기
                  </Button>
                  <Link className="cds--link ml-2 text-sm" href={`/admin/email-deliveries?mailbox=${mailbox.id}`}>
                    수신 기록
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={!!create}
        modalHeading="수신 메일함 추가"
        primaryButtonText={busy ? "만드는 중…" : "만들기"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(create?.address.trim() ?? "")}
        onRequestClose={() => setCreate(null)}
        onRequestSubmit={async () => {
          if (!create) return;
          setBusy(true);
          setAddressError("");
          try {
            const body = { address: create.address.trim(), customerId: create.customerId || null, acceptGuests: create.acceptGuests };
            const made = await guarded(() => api<Mailbox & { secret: string }>("POST", "/admin/mailboxes", { body }));
            setSecret({ address: made.address, webhookUrl: made.webhookUrl, secret: made.secret, rotated: false });
            setCreate(null);
            void reload();
          } catch (failure) {
            if (failure instanceof ApiFailure && failure.code === "REAUTH_CANCELLED") return;
            const code = failure instanceof ApiFailure ? failure.fieldCode("address") : undefined;
            setAddressError(code === "DUPLICATE" ? "이미 등록된 주소입니다." : code ? "메일 주소 형식을 확인하세요." : failureText(failure));
          } finally {
            setBusy(false);
          }
        }}
      >
        {create ? (
          <Stack gap={5}>
            <TextInput
              id="mailbox-address"
              labelText="받는 주소"
              helperText="고객이 메일을 보낼 주소입니다. 메일 공급자에서 이 주소의 메일을 웹훅으로 넘기도록 설정합니다."
              placeholder="help@support.example.com"
              maxLength={254}
              value={create.address}
              invalid={!!addressError}
              invalidText={addressError}
              onChange={(e) => setCreate({ ...create, address: e.target.value })}
            />
            {customerSelect("mailbox-customer", create, setCreate, null)}
            {guestToggle("mailbox-guests", create, setCreate)}
            <p className="text-xs text-(--cds-text-secondary)">만들면 비밀값을 한 번만 보여 줍니다. 만들기 전에 비밀번호를 다시 확인합니다.</p>
          </Stack>
        ) : null}
      </Modal>

      <Modal
        open={!!edit}
        modalHeading={`${edit?.mailbox.address ?? ""} 설정`}
        primaryButtonText="저장"
        secondaryButtonText="취소"
        onRequestClose={() => setEdit(null)}
        onRequestSubmit={async () => {
          if (!edit) return;
          const body = { customerId: edit.form.customerId || null, acceptGuests: edit.form.acceptGuests, isActive: edit.form.isActive };
          if (await run(() => api("PATCH", `/admin/mailboxes/${edit.mailbox.id}`, { body }), "메일함 설정을 저장했습니다.")) {
            setEdit(null);
            void reload();
          }
        }}
      >
        {edit ? (
          <Stack gap={5}>
            {customerSelect("mailbox-edit-customer", edit.form, (form) => setEdit({ ...edit, form }), edit.mailbox.customer)}
            {guestToggle("mailbox-edit-guests", edit.form, (form) => setEdit({ ...edit, form }))}
            <Toggle
              id="mailbox-edit-active"
              labelText="메일 받기"
              labelA="꺼짐 (웹훅이 404)"
              labelB="받는 중"
              toggled={edit.form.isActive}
              onToggle={(checked) => setEdit({ ...edit, form: { ...edit.form, isActive: checked } })}
            />
          </Stack>
        ) : null}
      </Modal>

      <Modal
        open={!!rotate}
        danger
        modalHeading="비밀값 바꾸기"
        primaryButtonText={busy ? "바꾸는 중…" : "바꾸기"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy}
        onRequestClose={() => setRotate(null)}
        onRequestSubmit={async () => {
          if (!rotate) return;
          setBusy(true);
          const ok = await run(async () => {
            const reply = await guarded(() => api<{ secret: string }>("POST", `/admin/mailboxes/${rotate.id}/rotate-secret`));
            setSecret({ address: rotate.address, webhookUrl: rotate.webhookUrl, secret: reply.secret, rotated: true });
          });
          setBusy(false);
          if (ok) setRotate(null);
        }}
      >
        <p className="text-sm">
          {rotate?.address}의 비밀값을 새로 만듭니다. 이전 비밀값은 바로 쓸 수 없게 되어, 메일 공급자 설정을 바꾸기 전까지 들어오는 메일은 서명 오류(401)로 거절됩니다. 바꾸기 전에 비밀번호를
          다시 확인합니다.
        </p>
      </Modal>
    </>
  );
}
