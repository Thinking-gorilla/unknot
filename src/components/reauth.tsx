"use client";

import { InlineNotification, PasswordInput, Stack } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useRef, useState } from "react";
import { api, ApiFailure, failureText } from "@/lib/api";

/**
 * 고위험 동작의 다시 인증. 서버가 REAUTH_REQUIRED 로 답하면 비밀번호를 묻고,
 * 확인되면 원래 동작을 한 번 더 실행한다.
 */
export function useReauth() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<{ retry: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void } | null>(null);

  const guarded = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (failure) {
      if (!(failure instanceof ApiFailure) || failure.code !== "REAUTH_REQUIRED") throw failure;
      return new Promise<T>((resolve, reject) => {
        pending.current = { retry: action, resolve: resolve as (value: unknown) => void, reject };
        setError("");
        setOpen(true);
      });
    }
  }, []);

  const close = (error?: unknown) => {
    setOpen(false);
    setPassword("");
    if (error) pending.current?.reject(error);
    pending.current = null;
  };
  async function confirm() {
    try {
      await api("POST", "/auth/reauth", { body: { currentPassword: password } });
    } catch (failure) {
      return setError(failure instanceof ApiFailure && failure.code === "INVALID_CREDENTIALS" ? "비밀번호가 맞지 않습니다." : failureText(failure));
    }
    const waiting = pending.current;
    pending.current = null;
    setOpen(false);
    setPassword("");
    if (waiting) waiting.retry().then(waiting.resolve, waiting.reject);
  }

  const dialog = (
    <Modal
      open={open}
      size="sm"
      modalHeading="본인 확인"
      primaryButtonText="확인"
      secondaryButtonText="취소"
      primaryButtonDisabled={!password}
      onRequestClose={() => close(new ApiFailure(403, "REAUTH_CANCELLED", "본인 확인을 취소했습니다."))}
      onRequestSubmit={() => void confirm()}
    >
      <Stack gap={5}>
        <p className="text-sm">권한이나 토큰을 바꾸는 동작은 비밀번호를 다시 확인합니다. 한 번 확인하면 10분 동안 유효합니다.</p>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <PasswordInput id="reauth-password" labelText="현재 비밀번호" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Stack>
    </Modal>
  );
  return { guarded, dialog };
}
