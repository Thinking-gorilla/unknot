"use client";

import { Button, Checkbox, CodeSnippet, InlineNotification, PasswordInput, SkeletonText, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { WorkAccounts } from "./work-accounts";
import { AppearanceSelect } from "@/components/appearance-settings";
import { ViewModeSwitch } from "@/components/view-mode-switch";
import { useViewer } from "@/components/viewer";
import { api, ApiFailure, dateTime, failureText, fieldText, NOTIFICATION_NAMES, tokenState } from "@/lib/api";

type Token = { id: string; name: string; tokenPrefix: string; scopes: string[]; state: string; expiresAt: string; lastUsedAt: string | null; lastUsedVia: string | null };

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8 border border-(--cds-border-subtle-00) p-6">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function PasswordCard({ staff }: { staff: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setNote(null);
    setFieldError(undefined);
    if (next !== again) return setFieldError("두 입력이 다릅니다.");
    setBusy(true);
    try {
      await api("POST", "/auth/password", { body: { currentPassword: current, newPassword: next } });
      setCurrent("");
      setNext("");
      setAgain("");
      setNote({ kind: "success", text: `비밀번호를 바꿨습니다. 다른 기기에서는 로그아웃됐${staff ? "고, 개인 토큰은 모두 폐기했습니다. 필요하면 새로 발급하세요." : "습니다."}` });
    } catch (failure) {
      const code = failure instanceof ApiFailure ? failure.fieldCode("newPassword") : undefined;
      if (code) setFieldError(fieldText(code));
      else setNote({ kind: "error", text: failure instanceof ApiFailure && failure.code === "INVALID_CREDENTIALS" ? "현재 비밀번호가 맞지 않습니다." : failureText(failure) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="비밀번호">
      <form onSubmit={submit} noValidate>
        <Stack gap={5}>
          {note ? <InlineNotification kind={note.kind} lowContrast hideCloseButton title={note.text} role="status" /> : null}
          {staff ? <p className="text-sm text-(--cds-text-secondary)">비밀번호를 바꾸면 발급한 개인 토큰을 모두 폐기합니다. CLI와 로컬 에이전트는 새 토큰으로 다시 연결해야 합니다.</p> : null}
          <PasswordInput id="current" labelText="현재 비밀번호" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          <PasswordInput id="next" labelText="새 비밀번호" helperText="10자 이상" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} invalid={!!fieldError} invalidText={fieldError} required />
          <PasswordInput id="again" labelText="한 번 더" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
          <div>
            <Button type="submit" disabled={busy}>
              비밀번호 바꾸기
            </Button>
          </div>
        </Stack>
      </form>
    </Card>
  );
}

const SCOPES = [
  { value: "tickets:read", label: "티켓 읽기" },
  { value: "tickets:write", label: "티켓 접수" },
  { value: "projects:read", label: "프로젝트 읽기" },
  { value: "projects:write", label: "프로젝트 쓰기" },
];

function TokensCard() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["tickets:read"]);
  const [allowMcp, setAllowMcp] = useState(true);
  const [days, setDays] = useState("90");
  const [password, setPassword] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ items: Token[] }>("GET", "/auth/api-tokens").then((page) => setTokens(page.items), () => undefined), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setError("");
    try {
      const expiresAt = new Date(Date.now() + Math.min(365, Math.max(1, Number(days) || 90)) * 24 * 3600_000).toISOString();
      const reply = await api<{ token: string }>("POST", "/auth/api-tokens", { body: { name, scopes, expiresAt, allowMcp, currentPassword: password } });
      setCreated(reply.token);
      setOpen(false);
      setName("");
      setPassword("");
      void load();
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.code === "INVALID_CREDENTIALS" ? "비밀번호가 맞지 않습니다." : failureText(failure));
    }
  }
  async function revoke(id: string) {
    await api("POST", `/auth/api-tokens/${id}/revoke`);
    void load();
  }

  return (
    <Card title="개인 토큰">
      <Stack gap={5}>
        <p className="text-sm text-(--cds-text-secondary)">외부 도구나 LLM(MCP)이 내 계정으로 unknot을 쓰게 할 때 발급합니다. 토큰은 내가 볼 수 있는 것만 봅니다. 계정당 10개까지 쓸 수 있습니다.</p>
        {created ? (
          <>
            <InlineNotification kind="success" lowContrast hideCloseButton title="토큰을 만들었습니다." subtitle="이 값은 지금 한 번만 보여 줍니다. 바로 복사해 보관하세요." />
            <CodeSnippet type="single" feedback="복사했습니다">
              {created}
            </CodeSnippet>
            <div>
              <Button kind="tertiary" size="md" onClick={() => setCreated(null)}>
                보관했습니다
              </Button>
            </div>
          </>
        ) : null}
        {tokens.length ? (
          <Table size="md" aria-label="개인 토큰">
            <TableHead>
              <TableRow>
                <TableHeader>이름</TableHeader>
                <TableHeader>범위</TableHeader>
                <TableHeader>상태</TableHeader>
                <TableHeader>만료</TableHeader>
                <TableHeader>마지막 사용</TableHeader>
                <TableHeader />
              </TableRow>
            </TableHead>
            <TableBody>
              {tokens.map((token) => (
                <TableRow key={token.id}>
                  <TableCell>
                    {token.name}
                    <div className="font-mono text-xs text-(--cds-text-helper)">{token.tokenPrefix}…</div>
                  </TableCell>
                  <TableCell>{token.scopes.map((scope) => SCOPES.find((s) => s.value === scope)?.label ?? scope).join(", ")}</TableCell>
                  <TableCell>
                    <Tag type={tokenState(token.state)[1]} size="sm">
                      {tokenState(token.state)[0]}
                    </Tag>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(token.expiresAt)}</TableCell>
                  <TableCell className="whitespace-nowrap">{token.lastUsedAt ? `${dateTime(token.lastUsedAt)} · ${token.lastUsedVia?.toUpperCase()}` : "—"}</TableCell>
                  <TableCell>
                    {token.state === "active" ? (
                      <Button kind="ghost" size="sm" onClick={() => void revoke(token.id)}>
                        폐기
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        <div>
          <Button kind="tertiary" onClick={() => setOpen(true)}>
            토큰 만들기
          </Button>
        </div>
      </Stack>
      <Modal
        open={open}
        modalHeading="토큰 만들기"
        primaryButtonText="만들기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!name.trim() || scopes.length === 0 || !password}
        onRequestClose={() => setOpen(false)}
        onRequestSubmit={() => void create()}
      >
        <Stack gap={5}>
          {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
          <TextInput id="token-name" labelText="이름" helperText="어디에 쓰는 토큰인지 알아볼 수 있게 적으세요." maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
          <fieldset>
            <legend className="cds--label">허용 범위</legend>
            {SCOPES.map((scope) => (
              <Checkbox
                key={scope.value}
                id={`scope-${scope.value}`}
                labelText={scope.label}
                checked={scopes.includes(scope.value)}
                onChange={(_event, { checked }) => setScopes((before) => (checked ? [...before, scope.value] : before.filter((value) => value !== scope.value)))}
              />
            ))}
          </fieldset>
          <Checkbox id="allow-mcp" labelText="MCP 사용 허용" checked={allowMcp} onChange={(_, { checked }) => setAllowMcp(checked)} />
          <p className="text-sm">로컬 에이전트는 프로젝트 읽기·쓰기와 MCP 사용 허용이 필요합니다.</p>
          <TextInput id="token-days" labelText="유효 기간(일)" helperText="1 ~ 365일" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          <PasswordInput id="token-password" labelText="현재 비밀번호" helperText="토큰을 만들 때마다 다시 확인합니다." autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Stack>
      </Modal>
    </Card>
  );
}

// 직원이 메일을 끌 수 있는 알림(코드·상태 정의서 9.5)의 설명.
const NOTIFICATION_HELP: Record<string, string> = {
  ticket_created: "담당자가 정해지지 않은 새 티켓이 내 팀(팀이 없으면 관리자)에 들어왔을 때",
  ticket_assigned: "다른 사람이 나를 티켓 담당자로 정했을 때",
  mentioned: "내부 메모에서 나를 언급했을 때",
  requester_replied: "내가 담당하는 티켓에 요청자가 답했을 때",
  reopen_requested: "종료된 티켓에 요청자가 재오픈을 요청했을 때",
  draft_created: "내가 담당하는 티켓에 승인할 답변 초안이 생겼을 때",
  task_assigned: "다른 사람이 나를 작업 담당자로 정했을 때",
  participant_added: "티켓의 참여자로 추가됐을 때",
  transfer_failed: "내가 맡은 티켓이나 담당 저장소의 GitHub 개발 이관이 실패했을 때",
  repository_assigned: "다른 사람이 나를 프로젝트 저장소의 담당자로 정했을 때",
  repository_deployment: "담당 저장소의 운영 배포·롤백이 성공하거나 실패했을 때",
};

/** 알림 메일 설정. 화면 알림은 늘 남고, 메일만 끄고 켤 수 있다. */
function NotificationCard() {
  const [items, setItems] = useState<{ kind: string; email: boolean }[] | null>(null);
  const [saved, setSaved] = useState<{ kind: string; email: boolean }[]>([]);
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ items: { kind: string; email: boolean }[] }>("GET", "/notification-settings").then(
      (page) => {
        setItems(page.items);
        setSaved(page.items);
      },
      (failure) => setNote({ kind: "error", text: failureText(failure) }),
    );
  }, []);
  const changed = !!items && items.some((item) => saved.find((s) => s.kind === item.kind)?.email !== item.email);
  async function save() {
    if (!items) return;
    setBusy(true);
    setNote(null);
    try {
      const page = await api<{ items: { kind: string; email: boolean }[] }>("PUT", "/notification-settings", { body: { items } });
      setItems(page.items);
      setSaved(page.items);
      setNote({ kind: "success", text: "알림 설정을 저장했습니다." });
    } catch (failure) {
      setNote({ kind: "error", text: failureText(failure) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="알림 메일">
      <Stack gap={5}>
        <p className="text-sm text-(--cds-text-secondary)">위쪽 메뉴의 알림에는 늘 남습니다. 여기서는 같은 알림을 메일로도 받을지 고릅니다.</p>
        {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null}
        {items ? (
          <ul>
            {items.map((item) => (
              <li key={item.kind} className="flex items-center justify-between gap-4 border-b border-(--cds-border-subtle-00) py-2">
                <div>
                  <p className="text-sm font-semibold">{NOTIFICATION_NAMES[item.kind] ?? item.kind}</p>
                  {NOTIFICATION_HELP[item.kind] ? <p className="text-xs text-(--cds-text-secondary)">{NOTIFICATION_HELP[item.kind]}</p> : null}
                </div>
                <Toggle
                  id={`notify-${item.kind}`}
                  size="sm"
                  labelText={`${NOTIFICATION_NAMES[item.kind] ?? item.kind} 메일`}
                  hideLabel
                  labelA="끔"
                  labelB="켬"
                  toggled={item.email}
                  onToggle={(checked) => setItems((list) => list?.map((row) => (row.kind === item.kind ? { ...row, email: checked } : row)) ?? null)}
                />
              </li>
            ))}
          </ul>
        ) : note ? null : (
          <SkeletonText paragraph lineCount={4} />
        )}
        <div>
          <Button disabled={!changed || busy} onClick={() => void save()}>
            저장
          </Button>
        </div>
      </Stack>
    </Card>
  );
}

export function Account({ role }: { role: string }) {
  const staff = role === "admin" || role === "agent";
  const viewer = useViewer();
  return (
    <>
      <Card title="화면 설정">
        <Stack gap={6}>
          <AppearanceSelect />
          {staff && viewer ? (
            <div>
              <p className="mb-2 text-xs text-(--cds-text-secondary)">보기 모드</p>
              <div className="max-w-xs"><ViewModeSwitch mode={viewer.viewMode} stay /></div>
              <p className="mt-2 text-xs text-(--cds-text-helper)">개인은 내 업무와 내 프로젝트만 메뉴에 보입니다. 계정에 저장되고 권한은 바뀌지 않습니다.</p>
            </div>
          ) : null}
        </Stack>
      </Card>
      <PasswordCard staff={staff} />
      {staff ? <WorkAccounts /> : null}
      {staff ? <NotificationCard /> : null}
      {staff ? <TokensCard /> : null}
    </>
  );
}
