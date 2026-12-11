"use client";

import { Button, InlineNotification, Link, Stack, TextInput } from "@carbon/react";
import { useState, type FormEvent } from "react";
import { api, failureText } from "@/lib/api";

export default function ForgotPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", "/auth/password-reset/request", { body: { email }, redirectOnAuth: false });
      setSent(true);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">비밀번호 재설정</h1>
        {sent ? (
          // 계정이 있는지 알려 주지 않는다.
          <InlineNotification kind="success" lowContrast hideCloseButton title="메일을 확인하세요." subtitle="입력한 주소로 등록된 계정이 있으면 재설정 링크를 보냈습니다. 링크는 1시간 동안 유효합니다." />
        ) : (
          <>
            {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
            <TextInput id="email" type="email" labelText="이메일" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <Button type="submit" disabled={busy}>
              재설정 링크 받기
            </Button>
          </>
        )}
        <Link href="/login">로그인으로 돌아가기</Link>
      </Stack>
    </form>
  );
}
