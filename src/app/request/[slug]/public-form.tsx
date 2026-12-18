"use client";

import { Button, SkeletonText } from "@carbon/react";
import { useEffect, useRef, useState } from "react";
import { BotCheck } from "@/components/bot-check";
import { TicketForm, type TicketOptions } from "@/components/ticket-form";
import { api, ApiFailure, dateTime, newKey } from "@/lib/api";

/** 공개 양식(API 명세 21.1). types는 공개 범위가 public이고 켜진 유형만, requiredFields는 유형별 필수 항목이다. */
type FormInfo = TicketOptions & { name: string; version: number; fixedType: string | null; requiredFields?: Record<string, string[]>; allowedFields?: Record<string, string[]>; conditionalFields?: Record<string, import("@/lib/project-workspace").RequestFieldRule[]>; botCheck: { siteKey: string | null } };
type Receipt = { receiptNumber: string; submittedAt: string };

export function PublicForm({ slug }: { slug: string }) {
  const base = `/public/forms/${encodeURIComponent(slug)}`;
  const [form, setForm] = useState<FormInfo | null>(null);
  const [missing, setMissing] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [round, setRound] = useState(0);
  const botToken = useRef("");
  // 접수 하나에 제출 키 하나. 응답을 못 받고 다시 눌러도 티켓이 두 번 생기지 않는다.
  const key = useRef("");
  useEffect(() => {
    key.current = newKey();
    api<FormInfo>("GET", base, { redirectOnAuth: false }).then(setForm, () => setMissing(true));
  }, [base]);

  if (missing || (form && form.types.length === 0)) {
    return (
      <section role="status" className="border border-(--cds-border-subtle-00) bg-app-surface-muted p-4">
        <h1 className="text-xl font-semibold">지금은 이 양식으로 접수할 수 없습니다.</h1>
        <p className="mt-2 text-sm text-(--cds-text-secondary)">주소가 바뀌었거나 접수를 닫았습니다. 안내받은 담당자에게 문의하세요.</p>
      </section>
    );
  }
  if (!form) return <SkeletonText paragraph lineCount={5} />;
  if (receipt) {
    return (
      <div role="status">
        <h1 className="text-2xl font-semibold">접수했습니다</h1>
        <p className="mt-4 text-sm text-(--cds-text-secondary)">접수 번호</p>
        <p className="font-mono text-3xl">{receipt.receiptNumber}</p>
        <p className="mt-4 text-sm">{dateTime(receipt.submittedAt)}에 접수했습니다. 처리 결과는 입력한 이메일로 알려 드립니다. 문의할 때 접수 번호를 알려 주세요.</p>
        <Button
          className="mt-6"
          kind="tertiary"
          onClick={() => {
            key.current = newKey();
            setReceipt(null);
            setRound((value) => value + 1);
          }}
        >
          다른 요청 접수
        </Button>
      </div>
    );
  }
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">{form.name}</h1>
      <TicketForm
        options={form}
        fixedType={form.fixedType}
        rules={Object.fromEntries(form.types.map((type) => [type, { allowed: form.allowedFields?.[type], required: form.requiredFields?.[type] ?? [], conditional: form.conditionalFields?.[type] }]))}
        askEmail
        submitLabel="접수"
        extra={<BotCheck siteKey={form.botCheck.siteKey} binding={slug} round={round} onToken={(token) => (botToken.current = token)} />}
        issueUpload={(file) => api("POST", `${base}/uploads`, { body: file, redirectOnAuth: false })}
        onSubmit={async (values, files) => {
          if (!botToken.current) throw new ApiFailure(422, "BOT_CHECK_FAILED", "봇 방지 검증을 먼저 마쳐 주세요.");
          const { type, ...rest } = values;
          try {
            setReceipt(
              await api<Receipt>("POST", `${base}/submissions`, {
                body: { ...rest, ...(form.fixedType ? {} : { type }), formVersion: form.version, botToken: botToken.current, attachments: files },
                idempotencyKey: key.current,
                redirectOnAuth: false,
              }),
            );
          } catch (failure) {
            // 검증 값은 한 번만 쓸 수 있다. 실패하면 새로 받는다.
            setRound((value) => value + 1);
            if (failure instanceof ApiFailure && failure.code === "VERSION_CONFLICT") {
              throw new ApiFailure(409, failure.code, "양식이 바뀌었습니다. 내용을 복사해 두고 화면을 새로 고친 뒤 다시 접수해 주세요.");
            }
            throw failure;
          }
        }}
      />
    </>
  );
}
