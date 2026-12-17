"use client";

import { Button, InlineNotification, Link, PasswordInput, Stack, TextInput } from "@carbon/react";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiFailure, failureText, fieldText, ROLE_NAMES } from "@/lib/api";
import { useHashToken } from "@/lib/use-hash-token";
import { reloadTo } from "@/lib/navigate";

type Invitation = { email: string; role: string; organizationName: string; customerName: string | null; expiresAt: string };

/** 초대 수락. 초대받은 이메일은 바꿀 수 없고, 이름과 비밀번호만 정한다. */
export default function InvitePage() {
  const token = useHashToken();
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [errors, setErrors] = useState<{ form?: string; name?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    api<Invitation>("POST", "/auth/invitations/lookup", { body: { token }, redirectOnAuth: false }).then(setInvitation, () => setInvalid(true));
  }, [token]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== again) return setErrors({ password: "두 입력이 다릅니다." });
    setBusy(true);
    setErrors({});
    try {
      const reply = await api<{ home: string }>("POST", "/auth/invitations/accept", { body: { token, name, password }, redirectOnAuth: false });
      reloadTo(reply.home);
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.fields.length) {
        setErrors({ name: fieldText(failure.fieldCode("name")), password: fieldText(failure.fieldCode("password")) });
      } else setErrors({ form: failureText(failure) });
      setBusy(false);
    }
  }

  if (token === undefined || (token && !invitation && !invalid)) return null;
  if (!token || invalid) {
    return (
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">초대 링크를 쓸 수 없습니다</h1>
        <p className="text-sm text-(--cds-text-secondary)">링크가 만료됐거나 이미 사용됐습니다. 초대한 사람에게 다시 보내 달라고 요청하세요.</p>
        <Link href="/login">로그인</Link>
      </Stack>
    );
  }
  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={6}>
        <h1 className="text-2xl font-semibold">계정 만들기</h1>
        <p className="text-sm text-(--cds-text-secondary)">
          {invitation!.organizationName}
          {invitation!.customerName ? ` · ${invitation!.customerName}` : ""}에 {ROLE_NAMES[invitation!.role]}(으)로 초대받았습니다.
        </p>
        {errors.form ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.form} role="alert" /> : null}
        <TextInput id="email" labelText="이메일" value={invitation!.email} readOnly />
        <TextInput id="name" labelText="이름" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} invalid={!!errors.name} invalidText={errors.name} required />
        <PasswordInput id="password" labelText="비밀번호" helperText="10자 이상" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!errors.password} invalidText={errors.password} required />
        <PasswordInput id="again" labelText="한 번 더" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
        <Button type="submit" disabled={busy}>
          계정 만들기
        </Button>
      </Stack>
    </form>
  );
}
