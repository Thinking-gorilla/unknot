"use client";

import { Button, InlineNotification, Select, SelectItem, Stack, TextArea, TextInput } from "@carbon/react";
import { useState, type FormEvent, type ReactNode } from "react";
import { AttachmentPicker, useUploads, type Issued, type UploadedFile, type UploadLimits } from "@/components/attachments";
import { ApiFailure, EXTRA_FIELD_NAMES, failureText, fieldText, TYPE_NAMES } from "@/lib/api";
import { fieldVisible, type RequestFieldRule } from "@/lib/project-workspace";

export type TicketOptions = {
  types: string[];
  subtypes: { code: string; name: string }[];
  customers?: { id: string; name: string }[];
  limits: UploadLimits;
};
export type TicketValues = {
  type: string;
  subtype?: string;
  title: string;
  body: string;
  environment?: string;
  reproSteps?: string;
  expectedResult?: string;
  doneCriteria?: string;
  customerId?: string;
  email?: string;
};
export type { UploadedFile };
/** 유형별로 받는 추가 항목과 필수 항목(코드·상태 정의서 17.2). allowed가 없으면 기본 받는 항목을 쓴다. */
export type FieldRules = Record<string, { allowed?: string[]; required: string[]; conditional?: RequestFieldRule[] }>;
type Extra = "environment" | "reproSteps" | "expectedResult" | "doneCriteria";

const DEFAULT_ALLOWED: Record<string, Extra[]> = { incident: [], bug: ["environment", "reproSteps", "expectedResult"], service_request: [], improvement: ["expectedResult", "doneCriteria"] };
/** 추가 항목을 그리는 순서와 안내. */
const EXTRAS: { name: Extra; help?: string; rows: number }[] = [
  { name: "reproSteps", help: "어떤 순서로 하면 문제가 생기는지 적어 주세요.", rows: 3 },
  { name: "environment", help: "브라우저, 기기, 계정 등", rows: 2 },
  { name: "expectedResult", rows: 2 },
  { name: "doneCriteria", help: "무엇이 되면 끝났다고 볼 수 있나요?", rows: 2 },
];

const TYPE_HELP: Record<string, string> = {
  incident: "서비스를 쓸 수 없거나 크게 느려졌을 때",
  bug: "기능이 기대와 다르게 동작할 때",
  service_request: "문의, 권한 부여, 구매처럼 처리를 요청할 때",
  improvement: "더 나아졌으면 하는 점을 제안할 때",
};

/**
 * 접수 양식. 포털 접수와 공개 양식이 함께 쓴다. 유형에 따라 물어보는 칸이 달라진다.
 * 파일은 받은 서명 주소로 브라우저가 바로 올리고, 접수할 때 uploadId 만 보낸다.
 */
export function TicketForm(props: {
  options: TicketOptions;
  fixedType?: string | null;
  askEmail?: boolean;
  submitLabel?: string;
  extra?: ReactNode;
  /** 유형별 받는 항목·필수 항목. 포털 카탈로그와 공개 양식이 준다. */
  rules?: FieldRules;
  initialType?: string;
  initialSubtype?: string;
  issueUpload(file: { fileName: string; contentType: string; sizeBytes: number }): Promise<Issued>;
  onSubmit(values: TicketValues, files: UploadedFile[]): Promise<void>;
}) {
  const { options, fixedType, rules } = props;
  const [values, setValues] = useState<TicketValues>(() => ({
    type: fixedType ?? (props.initialType && options.types.includes(props.initialType) ? props.initialType : (options.types[0] ?? "service_request")),
    subtype: props.initialSubtype ?? "inquiry",
    title: "",
    body: "",
  }));
  const uploads = useUploads(options.limits, props.issueUpload);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<TicketValues>) => setValues((current) => ({ ...current, ...patch }));
  const invalid = (name: string) => {
    const code = failure instanceof ApiFailure ? failure.fieldCode(name) : undefined;
    const text = name === "type" && code === "NOT_ALLOWED" ? "지금은 이 유형으로 접수할 수 없습니다. 다른 유형을 골라 주세요." : code === "REQUIRED" ? "꼭 적어 주세요." : fieldText(code);
    return { invalid: !!code, invalidText: text };
  };
  const { type } = values;
  const conditions = rules?.[type]?.conditional ?? [];
  const allowed = ((rules?.[type]?.allowed as Extra[] | undefined) ?? DEFAULT_ALLOWED[type] ?? []).filter((field) => fieldVisible(field, conditions, values));
  const required = [...(rules?.[type]?.required ?? []), ...conditions.flatMap(({ field }) => allowed.includes(field as Extra) ? [field] : [])];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (uploads.busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const { type, subtype, title, body, customerId, email, ...rest } = values;
      // 이 유형이 받는 항목만 보낸다. 필수 항목이 비어 있으면 보내기 전에 알린다(서버도 같은 검사를 한다).
      const byType: Partial<TicketValues> = Object.fromEntries(allowed.map((name) => [name, rest[name]]));
      const empty = [...new Set(required)].filter((name) => !(rest[name as Extra] ?? "").trim());
      if (empty.length) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "필수 항목을 채워 주세요.", empty.map((field) => ({ field, code: "REQUIRED" })));
      }
      await props.onSubmit(
        { type, title, body, ...(type === "service_request" ? { subtype } : {}), ...byType, ...(customerId ? { customerId } : {}), ...(props.askEmail ? { email } : {}) },
        uploads.uploaded,
      );
    } catch (error) {
      // 입력은 그대로 두고 다시 시도하게 한다.
      setFailure(error);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap={6}>
        {failure ? <InlineNotification kind="error" lowContrast hideCloseButton title={failureText(failure)} role="alert" /> : null}
        {fixedType ? null : (
          <Select id="type" labelText="유형" helperText={TYPE_HELP[type]} value={type} onChange={(e) => set({ type: e.target.value })} {...invalid("type")}>
            {options.types.map((code) => (
              <SelectItem key={code} value={code} text={TYPE_NAMES[code]} />
            ))}
            {options.types.includes(type) ? null : <SelectItem value={type} text={`${TYPE_NAMES[type] ?? type} (지금 받지 않음)`} />}
          </Select>
        )}
        {type === "service_request" ? (
          <Select id="subtype" labelText="요청 종류" value={values.subtype} onChange={(e) => set({ subtype: e.target.value })} {...invalid("subtype")}>
            {options.subtypes.map((subtype) => (
              <SelectItem key={subtype.code} value={subtype.code} text={subtype.name} />
            ))}
          </Select>
        ) : null}
        {options.customers?.length ? (
          <Select id="customerId" labelText="고객사" helperText="고객사를 대신해 접수할 때만 고릅니다." value={values.customerId ?? ""} onChange={(e) => set({ customerId: e.target.value || undefined })} {...invalid("customerId")}>
            <SelectItem value="" text="고객사 없음" />
            {options.customers.map((customer) => (
              <SelectItem key={customer.id} value={customer.id} text={customer.name} />
            ))}
          </Select>
        ) : null}
        {props.askEmail ? (
          <TextInput id="email" type="email" labelText="연락 이메일" helperText="처리 결과를 이 주소로 알려 드립니다." autoComplete="email" value={values.email ?? ""} onChange={(e) => set({ email: e.target.value })} {...invalid("email")} required />
        ) : null}
        <TextInput id="title" labelText="제목" maxLength={200} value={values.title} onChange={(e) => set({ title: e.target.value })} {...invalid("title")} required />
        <TextArea id="body" labelText="내용" rows={6} maxCount={20000} value={values.body} onChange={(e) => set({ body: e.target.value })} {...invalid("body")} required />
        {EXTRAS.filter((field) => allowed.includes(field.name)).map((field) => {
          const must = required.includes(field.name);
          const label = `${EXTRA_FIELD_NAMES[field.name]} (${must ? "필수" : "선택"})`;
          const options = [...new Set(conditions.filter((rule) => rule.whenField === field.name).map((rule) => rule.equals))];
          if (options.length) return (
            <div key={field.name}>
              <TextInput id={field.name} labelText={label} list={`${field.name}-options`} required={must}
                value={values[field.name] ?? ""} onChange={(e) => set({ [field.name]: e.target.value })} {...invalid(field.name)} />
              <datalist id={`${field.name}-options`}>{options.map((option) => <option key={option} value={option} />)}</datalist>
            </div>
          );
          return (
            <TextArea
              key={field.name}
              id={field.name}
              labelText={label}
              helperText={field.help}
              rows={field.rows}
              required={must}
              value={values[field.name] ?? ""}
              onChange={(e) => set({ [field.name]: e.target.value })}
              {...invalid(field.name)}
            />
          );
        })}
        <AttachmentPicker uploads={uploads} limits={options.limits} />
        {props.extra}
        <div>
          <Button type="submit" disabled={busy || uploads.busy}>
            {props.submitLabel ?? "접수"}
          </Button>
        </div>
      </Stack>
    </form>
  );
}
