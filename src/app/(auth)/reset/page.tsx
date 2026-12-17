"use client";

import { Button, InlineNotification, Link, PasswordInput, Stack } from "@carbon/react";
import { useState, type FormEvent } from "react";
import { api, ApiFailure, failureText, fieldText } from "@/lib/api";
import { useHashToken } from "@/lib/use-hash-token";

export default function ResetPage() {
  const token = useHashToken();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setFieldError(undefined);
    if (password !== again) return setFieldError("두 입력이 다릅니다.");
    setBusy(true);
    try {
      await api("POST", "/auth/password-reset/confirm", { body: { token, newPassword: password }, redirectOnAuth: false });
      setDone(true);
    } catch (failure) {
      const code = failure instanceof ApiFailure ? failure.fieldCode("newPassword") : undefined;
      if (code) setFieldError(fieldText(code));
      else setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  if (token === undefined) return null;
  if (done) {
    return (
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">비밀번호를 바꿨습니다</h1>
        <p className="text-sm text-(--cds-text-secondary)">모든 기기에서 로그아웃됐습니다. 새 비밀번호로 로그인하세요.</p>
        <Button href="/login">로그인</Button>
      </Stack>
    );
  }
  if (token === null) {
    return (
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">링크를 다시 열어 주세요</h1>
        <p className="text-sm text-(--cds-text-secondary)">메일의 재설정 링크로 들어와야 합니다. 링크가 만료됐다면 다시 요청하세요.</p>
        <Link href="/forgot">재설정 링크 다시 받기</Link>
      </Stack>
    );
  }
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">새 비밀번호</h1>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <PasswordInput id="password" labelText="새 비밀번호" helperText="10자 이상" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!fieldError} invalidText={fieldError} required />
        <PasswordInput id="again" labelText="한 번 더" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
        <Button type="submit" disabled={busy}>
          비밀번호 바꾸기
        </Button>
      </Stack>
    </form>
  );
}
