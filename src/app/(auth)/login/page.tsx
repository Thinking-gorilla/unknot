"use client";

import { Button, InlineNotification, Link, PasswordInput, Stack, TextInput } from "@carbon/react";
import { useState, type FormEvent } from "react";
import { api, failureText } from "@/lib/api";
import { reloadTo } from "@/lib/navigate";

/** SCR-01 로그인 */
export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const reply = await api<{ home: string }>("POST", "/auth/login", { body: { email, password }, redirectOnAuth: false });
      const next = new URLSearchParams(window.location.search).get("next");
      // 같은 사이트의 경로만 따라간다.
      reloadTo(next && next.startsWith("/") && !next.startsWith("//") ? next : reply.home);
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">로그인</h1>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <TextInput id="email" type="email" labelText="이메일" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <PasswordInput id="password" labelText="비밀번호" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <Button type="submit" disabled={busy}>
          로그인
        </Button>
        <Link href="/forgot">비밀번호를 잊었나요?</Link>
        <p className="text-xs text-(--cds-text-helper)">계정은 초대로만 만들어집니다. 초대 메일을 받지 못했다면 담당자에게 요청하세요.</p>
      </Stack>
    </form>
  );
}
