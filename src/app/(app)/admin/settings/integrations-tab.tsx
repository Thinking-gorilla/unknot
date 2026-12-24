"use client";

import { Button, Checkbox, CodeSnippet, InlineNotification, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api, dateTime, ROLE_NAMES, tokenState } from "@/lib/api";
import { ListStatus, Toolbar, useAction, useList, type Guard, type Named } from "./settings-kit";
import type { User } from "./users-tab";

// ── 연동: 서비스 계정과 토큰 ────────────────────────────────────

type ApiToken = { id: string; name: string; tokenPrefix: string; user: Named & { isServiceAccount: boolean }; scopes: string[]; allowMcp: boolean; state: string; expiresAt: string; lastUsedAt: string | null; lastUsedVia: string | null };
const SCOPE_NAMES: Record<string, string> = { "tickets:read": "티켓 읽기", "tickets:write": "티켓 접수" };

export function IntegrationsTab({ customers, guarded }: { customers: Named[]; guarded: Guard }) {
  const accounts = useList<User>("/admin/service-accounts");
  const tokens = useList<ApiToken>("/admin/api-tokens?limit=100");
  const { run, banner, problem, busy } = useAction();
  const [account, setAccount] = useState<{ name: string; role: string; customerId: string } | null>(null);
  const [issue, setIssue] = useState<{ user: User; name: string; scopes: string[]; days: string; allowMcp: boolean } | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const customerRole = (role: string) => role === "customer" || role === "customer_admin";

  return (
    <>
      {account || issue ? null : banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        외부 서비스와 LLM은 토큰으로 unknot을 씁니다. 서비스 계정은 로그인하지 않는 계정이고, 토큰은 그 계정이 볼 수 있는 것만 봅니다. 해결·종료, 관리 기능은 토큰으로 할 수 없습니다.{" "}
        <a className="cds--link" href="/api/v1/docs" target="_blank" rel="noreferrer">
          API 문서
        </a>
      </p>
      {created ? (
        <div className="mb-6">
          <InlineNotification kind="success" lowContrast hideCloseButton title="토큰을 만들었습니다." subtitle="이 값은 지금 한 번만 보여 줍니다. 바로 복사해 전달하세요." />
          <CodeSnippet type="single" feedback="복사했습니다">
            {created}
          </CodeSnippet>
          <Button className="mt-2" kind="tertiary" size="sm" onClick={() => setCreated(null)}>
            보관했습니다
          </Button>
        </div>
      ) : null}
      <Toolbar>
        <Button size="md" onClick={() => setAccount({ name: "", role: "customer_admin", customerId: customers[0]?.id ?? "" })}>
          서비스 계정 만들기
        </Button>
      </Toolbar>
      <ListStatus list={accounts} empty="서비스 계정이 없습니다." />
      {accounts.items.length ? (
        <Table size="md" aria-label="서비스 계정">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>역할</TableHeader>
              <TableHeader>범위</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {accounts.items.map((user) => (
              <TableRow key={user.id}>
                <TableCell>{user.name}</TableCell>
                <TableCell>{ROLE_NAMES[user.role]}</TableCell>
                <TableCell>{user.customer?.name ?? (user.allCustomers ? "모든 고객사" : "고객사 없는 티켓")}</TableCell>
                <TableCell>
                  <Tag type={user.status === "active" ? "green" : "gray"} size="sm">
                    {user.status === "active" ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {user.status === "active" ? (
                    <Button kind="ghost" size="sm" onClick={() => setIssue({ user, name: "", scopes: ["tickets:read"], days: "90", allowMcp: true })}>
                      토큰 발급
                    </Button>
                  ) : null}
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      const next = user.status === "active" ? "inactive" : "active";
                      if (await run(() => api("PATCH", `/admin/users/${user.id}`, { body: { status: next } }), next === "inactive" ? "비활성으로 바꿨습니다. 토큰이 모두 폐기됐습니다." : "다시 활성으로 바꿨습니다.")) {
                        void accounts.reload();
                        void tokens.reload();
                      }
                    }}
                  >
                    {user.status === "active" ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <h2 className="mb-2 mt-10 text-lg font-semibold">토큰</h2>
      <ListStatus list={tokens} empty="발급한 토큰이 없습니다." />
      {tokens.items.length ? (
        <Table size="md" aria-label="토큰">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>계정</TableHeader>
              <TableHeader>범위</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>만료</TableHeader>
              <TableHeader>마지막 사용</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {tokens.items.map((token) => (
              <TableRow key={token.id}>
                <TableCell>
                  {token.name}
                  <div className="font-mono text-xs text-(--cds-text-helper)">{token.tokenPrefix}…</div>
                </TableCell>
                <TableCell>
                  {token.user.name}
                  {token.user.isServiceAccount ? "" : " (개인)"}
                </TableCell>
                <TableCell>
                  {token.scopes.map((scope) => SCOPE_NAMES[scope] ?? scope).join(", ")}
                  {token.allowMcp ? " · MCP" : ""}
                </TableCell>
                <TableCell>
                  <Tag type={tokenState(token.state)[1]} size="sm">
                    {tokenState(token.state)[0]}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(token.expiresAt)}</TableCell>
                <TableCell className="whitespace-nowrap">{token.lastUsedAt ? `${dateTime(token.lastUsedAt)} · ${token.lastUsedVia?.toUpperCase()}` : "—"}</TableCell>
                <TableCell>
                  {token.state === "active" ? (
                    <Button kind="ghost" size="sm" disabled={busy} onClick={async () => (await run(() => api("POST", `/admin/api-tokens/${token.id}/revoke`), "토큰을 폐기했습니다.")) && void tokens.reload()}>
                      폐기
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={!!account}
        modalHeading="서비스 계정 만들기"
        primaryButtonText="만들기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!account?.name.trim() || busy}
        onRequestClose={() => setAccount(null)}
        onRequestSubmit={async () => {
          if (!account) return;
          const body = { name: account.name, role: account.role, ...(customerRole(account.role) ? { customerId: account.customerId || customers[0]?.id } : account.role === "agent" ? { allCustomers: true } : {}) };
          // 실패하면 입력을 그대로 두고 창 안에 이유를 보여 준다.
          if (await run(() => guarded(() => api("POST", "/admin/service-accounts", { body })), "서비스 계정을 만들었습니다. 토큰을 발급하세요.")) {
            setAccount(null);
            void accounts.reload();
          }
        }}
      >
        {account ? (
          <Stack gap={5}>
            {problem}
            <TextInput id="sa-name" labelText="이름" helperText="어느 시스템이 쓰는 계정인지 적으세요." maxLength={50} value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} />
            <Select id="sa-role" labelText="역할" helperText="고객사 시스템에는 고객사 관리자(그 고객사 전체) 또는 고객(자기 접수만)을 줍니다." value={account.role} onChange={(e) => setAccount({ ...account, role: e.target.value })}>
              {["customer_admin", "customer", "agent", "member"].map((code) => (
                <SelectItem key={code} value={code} text={code === "agent" ? "담당자 (모든 고객사)" : ROLE_NAMES[code]} />
              ))}
            </Select>
            {customerRole(account.role) ? (
              <Select id="sa-customer" labelText="고객사" value={account.customerId || customers[0]?.id} onChange={(e) => setAccount({ ...account, customerId: e.target.value })}>
                {customers.map((customer) => (
                  <SelectItem key={customer.id} value={customer.id} text={customer.name} />
                ))}
              </Select>
            ) : null}
          </Stack>
        ) : null}
      </Modal>
      <Modal
        open={!!issue}
        modalHeading={`${issue?.user.name ?? ""} 토큰 발급`}
        primaryButtonText="발급"
        secondaryButtonText="취소"
        primaryButtonDisabled={!issue?.name.trim() || !issue?.scopes.length || busy}
        onRequestClose={() => setIssue(null)}
        onRequestSubmit={async () => {
          if (!issue) return;
          const expiresAt = new Date(Date.now() + Math.min(365, Math.max(1, Number(issue.days) || 90)) * 24 * 3600_000).toISOString();
          const ok = await run(async () => {
            const reply = await guarded(() => api<{ token: string }>("POST", `/admin/service-accounts/${issue.user.id}/tokens`, { body: { name: issue.name, scopes: issue.scopes, expiresAt, allowMcp: issue.allowMcp } }));
            setCreated(reply.token);
            void tokens.reload();
          });
          // 실패하면 입력을 그대로 두고 창 안에 이유를 보여 준다.
          if (ok) setIssue(null);
        }}
      >
        {issue ? (
          <Stack gap={5}>
            {problem}
            <TextInput id="tk-name" labelText="이름" maxLength={50} value={issue.name} onChange={(e) => setIssue({ ...issue, name: e.target.value })} />
            <fieldset>
              <legend className="cds--label">허용 범위</legend>
              {Object.entries(SCOPE_NAMES).map(([scope, label]) => (
                <Checkbox key={scope} id={`tk-${scope}`} labelText={label} checked={issue.scopes.includes(scope)} onChange={(_e, { checked }) => setIssue({ ...issue, scopes: checked ? [...issue.scopes, scope] : issue.scopes.filter((value) => value !== scope) })} />
              ))}
            </fieldset>
            <TextInput id="tk-days" labelText="유효 기간(일)" helperText="1 ~ 365일" inputMode="numeric" value={issue.days} onChange={(e) => setIssue({ ...issue, days: e.target.value })} />
            <Toggle id="tk-mcp" labelText="MCP 연결 허용" labelA="HTTP API만" labelB="MCP도 허용" toggled={issue.allowMcp} onToggle={(checked) => setIssue({ ...issue, allowMcp: checked })} />
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}
