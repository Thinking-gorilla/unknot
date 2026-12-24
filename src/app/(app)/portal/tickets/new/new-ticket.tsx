"use client";

import { InlineNotification, SkeletonText } from "@carbon/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { LinkButton } from "@/components/link-button";
import { TicketForm, type FieldRules, type TicketOptions } from "@/components/ticket-form";
import { readTicketOptions } from "@/lib/options";
import { api, ApiFailure, failureText, isConflict, newKey } from "@/lib/api";

/** GET /portal/catalog(API 명세 21.1). types는 요청자에게 보이고 켜진 유형이다. */
import type { RequestFieldRule } from "@/lib/project-workspace";

export type Catalog = {
  configVersion: number;
  entries: { key: string; type?: string; subtype?: string | null }[];
  types: { type: string; requiredFields: string[]; allowedFields: string[]; conditionalFields?: RequestFieldRule[] }[];
  subtypes: { code: string; name: string }[];
};

export function NewTicket({ initialType, initialSubtype }: { initialType?: string; initialSubtype?: string }) {
  const router = useRouter();
  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  // 이 화면에서 만드는 접수 하나에 제출 키 하나. 다시 눌러도 티켓이 두 번 생기지 않는다.
  const key = useRef("");
  const loadCatalog = useCallback(() => api<Catalog>("GET", "/portal/catalog").then(setCatalog), []);
  useEffect(() => {
    key.current = newKey();
    readTicketOptions().then(setOptions, (failure) => setError(failureText(failure)));
    loadCatalog().catch((failure) => setError(failureText(failure)));
  }, [loadCatalog]);

  if (error) return <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" />;
  if (!options || !catalog) return <SkeletonText paragraph lineCount={5} />;
  if (catalog.types.length === 0)
    return (
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        title="지금은 포털에서 받을 수 있는 요청 유형이 없습니다."
        subtitle="이미 접수한 요청은 내 티켓에서 볼 수 있습니다. 급한 일은 담당자에게 직접 연락해 주세요."
      />
    );
  const rules: FieldRules = Object.fromEntries(catalog.types.map((t) => [t.type, { allowed: t.allowedFields, required: t.requiredFields, conditional: t.conditionalFields }]));
  return (
    <>
      <TicketForm
        options={{ ...options, types: catalog.types.map((t) => t.type), subtypes: catalog.subtypes }}
        rules={rules}
        initialType={initialType}
        initialSubtype={initialSubtype}
        issueUpload={(file) => api("POST", "/uploads", { body: file })}
        onSubmit={async (values, files) => {
          try {
            const ticket = await api<{ id: string }>("POST", "/tickets", {
              body: { ...values, configVersion: catalog.configVersion, attachments: files.map(({ uploadId }) => ({ uploadId })) },
              idempotencyKey: key.current,
            });
            router.push(`/portal/tickets/${ticket.id}`);
          } catch (failure) {
            if (isConflict(failure)) {
              // 양식 설정이 바뀌었다. 입력한 값은 양식에 그대로 두고 카탈로그만 새로 읽는다.
              key.current = newKey();
              await loadCatalog().catch(() => undefined);
              throw new ApiFailure(409, "VERSION_CONFLICT", "양식이 바뀌었습니다. 새로 불러왔으니 항목을 확인하고 다시 접수해 주세요.");
            }
            throw failure;
          }
        }}
      />
      <p className="mt-6 text-sm text-(--cds-text-secondary)">
        먼저 답을 찾아보시겠어요?{" "}
        <LinkButton kind="ghost" size="sm" href="/portal/faq">
          자주 묻는 질문
        </LinkButton>
      </p>
    </>
  );
}
