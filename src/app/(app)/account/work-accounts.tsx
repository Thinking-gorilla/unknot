"use client";

import { Button, InlineNotification, PasswordInput, SkeletonText, Stack, TextInput } from "@carbon/react";
import { useEffect, useState } from "react";
import { useReauth } from "@/components/reauth";
import { api, ApiFailure, dateTime, failureText, fieldText } from "@/lib/api";
import type { MyAccounts } from "@/lib/my-work";

/** 내 업무에 쓰는 본인의 Jira·GitHub 계정(API 명세 28장). */
export function WorkAccounts({ onChange }: { onChange?: () => void } = {}) {
  const { guarded, dialog } = useReauth();
  const [accounts, setAccounts] = useState<MyAccounts | null>(null);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [login, setLogin] = useState("");
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [fields, setFields] = useState<{ email?: string; login?: string }>({});
  const [busy, setBusy] = useState(false);
  const show = (next: MyAccounts) => {
    setAccounts(next);
    setLogin(next.github ?? "");
  };
  useEffect(() => {
    api<MyAccounts>("GET", "/me/accounts").then(show, (failure) => setNote({ kind: "error", text: failureText(failure) }));
  }, []);

  async function run(action: () => Promise<MyAccounts>, done: string) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    setFields({});
    try {
      show(await guarded(action));
      onChange?.();
      setNote({ kind: "success", text: done });
      setEditing(false);
      setToken("");
    } catch (failure) {
      const [emailCode, loginCode] = failure instanceof ApiFailure ? [failure.fieldCode("email"), failure.fieldCode("login")] : [];
      const text = (code?: string) => (code === "DUPLICATE" ? "다른 사람이 이미 연결한 계정입니다." : fieldText(code));
      if (emailCode || loginCode) setFields({ email: text(emailCode), login: text(loginCode) });
      else setNote({ kind: "error", text: failure instanceof ApiFailure && failure.code === "SERVICE_REJECTED" ? "Jira가 이메일이나 토큰을 받지 않았습니다. 값을 확인해 주세요." : failureText(failure) });
    } finally {
      setBusy(false);
    }
  }
  const jira = accounts?.jira;
  const form = accounts?.jiraSite && (!jira || !jira.usable || editing);

  return (
    <section id="work-accounts" className="mb-8 scroll-mt-16 border border-(--cds-border-subtle-00) p-6">
      <h2 className="mb-4 text-lg font-semibold">업무 계정</h2>
      <Stack gap={5}>
        <p className="text-sm text-(--cds-text-secondary)">나에게 배정된 이슈를 <strong>내 업무</strong>에 모으고, Jira 공수와 댓글을 내 이름으로 남길 때 씁니다.</p>
        {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null}
        {!accounts ? (note ? null : <SkeletonText paragraph lineCount={3} />) : (
          <>
            <h3 className="text-base font-semibold">Jira</h3>
            {!accounts.jiraSite ? <p className="text-sm">아직 조직의 Jira가 연결되지 않았습니다. 관리자가 운영 설정의 외부 서비스에서 먼저 연결해야 합니다.</p> : null}
            {jira ? (
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <p><strong>{jira.name}</strong> · {jira.email}<br /><span className="text-(--cds-text-secondary)">{jira.usable ? `${dateTime(jira.connectedAt)}에 연결` : "저장한 값을 쓸 수 없습니다. 다시 연결해 주세요."}</span></p>
                <div className="flex gap-2">
                  {jira.usable && !editing ? <Button size="sm" kind="tertiary" disabled={busy} onClick={() => { setEmail(jira.email); setEditing(true); }}>토큰 바꾸기</Button> : null}
                  <Button size="sm" kind="ghost" disabled={busy} onClick={() => void run(() => api<MyAccounts>("DELETE", "/me/accounts/jira"), "Jira 연결을 해제했습니다.")}>연결 해제</Button>
                </div>
              </div>
            ) : null}
            {form ? (
              <form onSubmit={(event) => { event.preventDefault(); void run(() => api<MyAccounts>("PUT", "/me/accounts/jira", { body: { email: email.trim(), token: token.trim() } }), "Jira 계정을 연결했습니다."); }}>
                <Stack gap={5}>
                  <p className="text-sm">
                    <a className="cds--link" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">Atlassian API 토큰 화면</a>에서 <strong>Create API token</strong>으로 만든 토큰을 넣으세요. 범위를 고르는 토큰(with scopes)은 쓸 수 없습니다.
                  </p>
                  <TextInput id="jira-email" type="email" labelText="Atlassian 계정 이메일" helperText={accounts.jiraSite} autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} invalid={!!fields.email} invalidText={fields.email} />
                  <PasswordInput id="jira-token" labelText="API 토큰" helperText="암호화해 저장하고 다시 보여 주지 않습니다." autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
                  <div className="flex gap-2">
                    <Button type="submit" size="md" disabled={busy || !email.trim() || !token.trim()}>{busy ? "확인 중…" : "확인하고 연결"}</Button>
                    {editing ? <Button size="md" kind="ghost" onClick={() => { setEditing(false); setToken(""); }}>취소</Button> : null}
                  </div>
                </Stack>
              </form>
            ) : null}
            <h3 className="text-base font-semibold">GitHub</h3>
            <form className="flex flex-wrap items-start gap-3" onSubmit={(event) => { event.preventDefault(); void run(() => api<MyAccounts>("PUT", "/me/accounts/github", { body: { login: login.trim() || null } }), "GitHub 계정을 저장했습니다."); }}>
              <div className="min-w-56 flex-1">
                <TextInput id="github-login" labelText="GitHub 계정 이름" helperText="이 계정에 배정된 이슈를 찾습니다. 토큰은 필요하지 않습니다." maxLength={100} value={login} onChange={(event) => setLogin(event.target.value)} invalid={!!fields.login} invalidText={fields.login} />
              </div>
              <Button type="submit" size="md" className="mt-6" disabled={busy || login.trim().toLowerCase() === (accounts.github ?? "")}>저장</Button>
            </form>
          </>
        )}
      </Stack>
      {dialog}
    </section>
  );
}
