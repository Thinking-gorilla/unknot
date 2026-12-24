"use client";

import {
  Button, Checkbox, InlineNotification, PasswordInput, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow, Tag, TextInput, Toggle,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api, ApiFailure, dateTime, failureText, fieldText, ROLE_NAMES } from "@/lib/api";
import { ListMore, ListStatus, Toolbar, useAction, useList, type Guard, type Named } from "./settings-kit";

// ── 사용자와 초대 ───────────────────────────────────────────────

export type User = { id: string; email: string | null; name: string; role: string; isServiceAccount: boolean; customer: Named | null; allCustomers: boolean; customerAccess: Named[]; status: string; lastLoginAt: string | null };
type Invitation = { id: string; email: string; role: string; customer: Named | null; state: string; expiresAt: string; mail: { status: string; attempts: number } | null };
const INVITE_STATE: Record<string, [string, "blue" | "green" | "gray" | "red"]> = { pending: ["대기", "blue"], accepted: ["수락", "green"], expired: ["만료", "gray"], revoked: ["취소", "red"] };
export const MAIL_STATE: Record<string, string> = { queued: "보내는 중", sent: "보냄", failed: "실패" };
const customerRole = (role: string) => role === "customer" || role === "customer_admin";

function RegistrationModal({ customers, guarded, onClose, onRegistered }: {
  customers: Named[]; guarded: Guard; onClose: () => void; onRegistered: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [customerId, setCustomerId] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const needsCustomer = customerRole(role);
  const mismatch = confirmation !== "" && confirmation !== password;
  const canSave = name.trim() && email.trim() && password && password === confirmation && (!needsCustomer || customerId);
  const nameError = fieldText(failure?.fieldCode("name"));
  const emailError = failure?.fieldCode("email") === "DUPLICATE"
    ? "이미 등록되었거나 완료되지 않은 초대에 쓰인 주소입니다."
    : fieldText(failure?.fieldCode("email"));
  const passwordError = fieldText(failure?.fieldCode("password"));
  const customerError = fieldText(failure?.fieldCode("customerId"));

  async function submit() {
    if (!canSave || saving) return;
    setSaving(true);
    setError("");
    setFailure(null);
    try {
      await guarded(() => api("POST", "/admin/users", { body: {
        name, email, role, password, customerId: needsCustomer ? customerId : null,
      } }));
      onRegistered();
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "REAUTH_CANCELLED") return;
      if (error instanceof ApiFailure) setFailure(error);
      setError(failureText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open modalHeading="사용자 등록" primaryButtonText="등록" secondaryButtonText="취소"
      primaryButtonDisabled={saving || !canSave} onRequestClose={() => { if (!saving) onClose(); }} onRequestSubmit={() => void submit()}>
      <Stack gap={5}>
        <p className="text-sm">등록한 사용자는 입력한 이메일과 초기 비밀번호로 바로 로그인할 수 있습니다.</p>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <TextInput id="registration-name" labelText="이름" maxLength={50} required disabled={saving} value={name}
          invalid={!!nameError} invalidText={nameError} onChange={(event) => setName(event.target.value)} />
        <TextInput id="registration-email" type="email" labelText="이메일" maxLength={254} required disabled={saving} value={email}
          invalid={!!emailError} invalidText={emailError} onChange={(event) => setEmail(event.target.value)} />
        <Select id="registration-role" labelText="역할" disabled={saving} value={role} onChange={(event) => setRole(event.target.value)}>
          {Object.entries(ROLE_NAMES).map(([code, label]) => <SelectItem key={code} value={code} text={label} />)}
        </Select>
        {needsCustomer ? (
          <Select id="registration-customer" labelText="소속 고객사" required disabled={saving} value={customerId}
            invalid={!!customerError} invalidText={customerError} onChange={(event) => setCustomerId(event.target.value)}>
            <SelectItem value="" text={customers.length ? "고객사 선택" : "등록된 활성 고객사가 없습니다"} />
            {customers.map((customer) => <SelectItem key={customer.id} value={customer.id} text={customer.name} />)}
          </Select>
        ) : null}
        <PasswordInput id="registration-password" labelText="초기 비밀번호" helperText="10자 이상" autoComplete="new-password"
          maxLength={128} required disabled={saving} value={password} invalid={!!passwordError} invalidText={passwordError}
          onChange={(event) => setPassword(event.target.value)} />
        <PasswordInput id="registration-confirmation" labelText="초기 비밀번호 확인" autoComplete="new-password"
          maxLength={128} required disabled={saving} value={confirmation} invalid={mismatch} invalidText="초기 비밀번호와 일치해야 합니다."
          onChange={(event) => setConfirmation(event.target.value)} />
      </Stack>
    </Modal>
  );
}

export function UsersTab({ customers, guarded, viewerEmail }: { customers: (Named & { isActive: boolean })[]; guarded: Guard; viewerEmail: string }) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  // 사용자와 초대는 계속 늘어난다. 한 장씩 읽고 "더 보기"로 잇는다(검색은 서버가 한다).
  const users = useList<User>(`/admin/users?limit=100&query=${encodeURIComponent(query)}`, { paged: true });
  const invitations = useList<Invitation>("/admin/invitations?limit=100", { paged: true });
  const { run, banner, problem, busy } = useAction();
  const [registering, setRegistering] = useState(false);
  const [invite, setInvite] = useState<{ email: string; role: string; customerId: string } | null>(null);
  const [roleEdit, setRoleEdit] = useState<{ user: User; role: string; customerId: string } | null>(null);
  const [edit, setEdit] = useState<User | null>(null);
  const [scope, setScope] = useState<{ allCustomers: boolean; ids: string[] }>({ allCustomers: false, ids: [] });
  const people = users.items.filter((user) => !user.isServiceAccount);

  async function saveRole() {
    if (!roleEdit) return;
    const { user, role, customerId } = roleEdit;
    const ok = await run(
      () => guarded(() => api("PATCH", `/admin/users/${user.id}`, { body: { role, customerId: customerRole(role) ? customerId : null } })),
      "계정의 역할과 소속을 저장했습니다.",
    );
    if (ok) {
      setRoleEdit(null);
      void users.reload();
    }
  }

  async function sendInvite() {
    if (!invite) return;
    // 높은 권한의 초대는 서버가 본인 확인(REAUTH_REQUIRED)을 요구할 수 있다. 다른 고위험 동작과 같은 흐름을 탄다.
    const ok = await run(
      () => guarded(() => api("POST", "/admin/invitations", { body: { email: invite.email, role: invite.role, ...(customerRole(invite.role) ? { customerId: invite.customerId || customers[0]?.id } : {}) } })),
      "초대 메일을 보냈습니다. 링크는 72시간 동안 유효합니다.",
    );
    if (ok) {
      setInvite(null);
      void invitations.reload();
    }
  }
  async function saveScope() {
    if (!edit) return;
    const ok = await run(() => guarded(() => api("PUT", `/admin/users/${edit.id}/customer-access`, {
      body: { allCustomers: scope.allCustomers, customerIds: scope.allCustomers ? [] : scope.ids },
    })), "조회 범위를 바꿨습니다. 그 계정은 다시 로그인해야 합니다.");
    if (ok) {
      setEdit(null);
      void users.reload();
    }
  }

  return (
    <>
      {roleEdit || invite || edit ? null : banner}
      <Toolbar>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          setQuery(search.trim());
        }}>
          <TextInput id="access-search" size="md" labelText="이름 또는 이메일" value={search} onChange={(event) => setSearch(event.target.value)} />
          <Button kind="secondary" size="md" type="submit">검색</Button>
        </form>
        <Button size="md" onClick={() => setRegistering(true)}>사용자 등록</Button>
        <Button size="md" kind="secondary" onClick={() => setInvite({ email: "", role: "customer", customerId: customers[0]?.id ?? "" })}>
          초대하기
        </Button>
      </Toolbar>
      <Table size="md" aria-label="사용자">
        <TableHead>
          <TableRow>
            <TableHeader>이름</TableHeader>
            <TableHeader>역할</TableHeader>
            <TableHeader>소속·범위</TableHeader>
            <TableHeader>상태</TableHeader>
            <TableHeader>마지막 로그인</TableHeader>
            <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {people.map((user) => (
            <TableRow key={user.id}>
              <TableCell>
                {user.name}
                <div className="text-xs text-(--cds-text-helper)">{user.email}</div>
              </TableCell>
              <TableCell>{ROLE_NAMES[user.role]}</TableCell>
              <TableCell>
                {user.customer?.name ?? (user.role === "admin" || user.allCustomers ? "모든 고객사" : user.role === "agent" ? user.customerAccess.map((c) => c.name).join(", ") || "지정한 고객사 없음" : "—")}
              </TableCell>
              <TableCell>
                <Tag type={user.status === "active" ? "green" : "gray"} size="sm">
                  {user.status === "active" ? "활성" : "비활성"}
                </Tag>
              </TableCell>
              <TableCell className="whitespace-nowrap">{dateTime(user.lastLoginAt)}</TableCell>
              <TableCell className="whitespace-nowrap">
                <Button kind="ghost" size="sm" disabled={user.email === viewerEmail} onClick={() => setRoleEdit({ user, role: user.role, customerId: user.customer?.id ?? "" })}>
                  권한 편집
                </Button>
                {user.role === "agent" ? (
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setEdit(user);
                      setScope({ allCustomers: user.allCustomers, ids: user.customerAccess.map((c) => c.id) });
                    }}
                  >
                    범위
                  </Button>
                ) : null}
                <Button
                  kind="ghost"
                  size="sm"
                  disabled={user.email === viewerEmail || busy}
                  onClick={async () => {
                    const next = user.status === "active" ? "inactive" : "active";
                    if (await run(() => api("PATCH", `/admin/users/${user.id}`, { body: { status: next } }), next === "inactive" ? "비활성으로 바꿨습니다. 세션과 토큰이 끝났습니다." : "다시 활성으로 바꿨습니다.")) void users.reload();
                  }}
                >
                  {user.status === "active" ? "비활성" : "활성"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ListStatus list={{ ...users, items: people }} empty="표시할 사용자가 없습니다." />
      <ListMore list={users} />

      <h2 className="mb-2 mt-10 text-lg font-semibold">초대</h2>
      <ListStatus list={invitations} empty="보낸 초대가 없습니다." />
      {invitations.items.length ? (
        <Table size="md" aria-label="초대">
          <TableHead>
            <TableRow>
              <TableHeader>이메일</TableHeader>
              <TableHeader>역할</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>메일</TableHeader>
              <TableHeader>만료</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {invitations.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{row.email}</TableCell>
                <TableCell>
                  {ROLE_NAMES[row.role]}
                  {row.customer ? ` · ${row.customer.name}` : ""}
                </TableCell>
                <TableCell>
                  <Tag type={INVITE_STATE[row.state]?.[1] ?? "gray"} size="sm">
                    {INVITE_STATE[row.state]?.[0] ?? row.state}
                  </Tag>
                </TableCell>
                <TableCell>{row.mail ? (MAIL_STATE[row.mail.status] ?? row.mail.status) : "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.expiresAt)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {row.state === "pending" || row.state === "expired" ? (
                    <>
                      <Button kind="ghost" size="sm" disabled={busy} onClick={async () => (await run(() => guarded(() => api("POST", `/admin/invitations/${row.id}/resend`)), "새 링크를 보냈습니다. 이전 링크는 쓸 수 없습니다.")) && void invitations.reload()}>
                        다시 보내기
                      </Button>
                      <Button kind="ghost" size="sm" disabled={busy} onClick={async () => (await run(() => api("POST", `/admin/invitations/${row.id}/revoke`), "초대를 취소했습니다.")) && void invitations.reload()}>
                        취소
                      </Button>
                    </>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <ListMore list={invitations} />

      {registering ? (
        <RegistrationModal customers={customers.filter(({ isActive }) => isActive)} guarded={guarded}
          onClose={() => setRegistering(false)}
          onRegistered={() => {
            setRegistering(false);
            void run(users.reload, "사용자를 등록했습니다.");
          }} />
      ) : null}
      <Modal open={!!invite} modalHeading="초대하기" primaryButtonText="초대 메일 보내기" secondaryButtonText="취소" primaryButtonDisabled={!invite?.email || busy} onRequestClose={() => setInvite(null)} onRequestSubmit={() => void sendInvite()}>
        {invite ? (
          <Stack gap={5}>
            {problem}
            <TextInput id="invite-email" type="email" labelText="이메일" helperText="이 주소로만 계정을 만들 수 있습니다." value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} />
            <Select id="invite-role" labelText="역할" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
              {Object.entries(ROLE_NAMES).map(([code, name]) => (
                <SelectItem key={code} value={code} text={name} />
              ))}
            </Select>
            {customerRole(invite.role) ? (
              <Select id="invite-customer" labelText="고객사" value={invite.customerId || customers[0]?.id} onChange={(e) => setInvite({ ...invite, customerId: e.target.value })}>
                {customers.map((customer) => (
                  <SelectItem key={customer.id} value={customer.id} text={customer.name} />
                ))}
              </Select>
            ) : null}
          </Stack>
        ) : null}
      </Modal>
      {roleEdit ? (
        <Modal open modalHeading={`${roleEdit.user.name}의 권한`} primaryButtonText="저장" secondaryButtonText="취소"
          primaryButtonDisabled={
            busy ||
            (customerRole(roleEdit.role) && !roleEdit.customerId) ||
            (roleEdit.role === roleEdit.user.role && roleEdit.customerId === (roleEdit.user.customer?.id ?? ""))
          }
          onRequestClose={() => setRoleEdit(null)} onRequestSubmit={() => void saveRole()}>
          <Stack gap={5}>
            {banner}
            <Select id="access-role" labelText="역할" value={roleEdit.role} onChange={(event) => setRoleEdit({ ...roleEdit, role: event.target.value })}>
              {Object.entries(ROLE_NAMES).map(([code, name]) => <SelectItem key={code} value={code} text={name} />)}
            </Select>
            {customerRole(roleEdit.role) ? (
              <Select id="access-customer" labelText="소속 고객사" value={roleEdit.customerId} onChange={(event) => setRoleEdit({ ...roleEdit, customerId: event.target.value })}>
                <SelectItem value="" text="고객사 선택" />
                {customers.map((customer) => <SelectItem key={customer.id} value={customer.id} text={customer.name} />)}
              </Select>
            ) : null}
            <p className="text-sm">고객사 관리자는 소속 고객사의 문의 전체를 볼 수 있습니다. 권한을 바꾸면 해당 계정은 다시 로그인해야 합니다.</p>
          </Stack>
        </Modal>
      ) : null}
      <Modal open={!!edit} modalHeading={`${edit?.name ?? ""}의 조회 범위`} primaryButtonText="저장" secondaryButtonText="취소" primaryButtonDisabled={busy} onRequestClose={() => setEdit(null)} onRequestSubmit={() => void saveScope()}>
        <Stack gap={5}>
          {edit ? problem : null}
          <p className="text-sm">담당자는 지정한 고객사의 티켓과 고객사 없는 티켓을 봅니다. 저장하면 이 계정의 세션과 토큰이 끝납니다.</p>
          <Toggle id="scope-all" labelText="모든 고객사" labelA="지정한 고객사만" labelB="모든 고객사" toggled={scope.allCustomers} onToggle={(checked) => setScope({ ...scope, allCustomers: checked })} />
          {scope.allCustomers ? null : (
            <fieldset>
              <legend className="cds--label">볼 수 있는 고객사</legend>
              {customers.map((customer) => (
                <Checkbox
                  key={customer.id}
                  id={`scope-${customer.id}`}
                  labelText={customer.name}
                  checked={scope.ids.includes(customer.id)}
                  onChange={(_e, { checked }) => setScope({ ...scope, ids: checked ? [...scope.ids, customer.id] : scope.ids.filter((id) => id !== customer.id) })}
                />
              ))}
            </fieldset>
          )}
        </Stack>
      </Modal>
    </>
  );
}
