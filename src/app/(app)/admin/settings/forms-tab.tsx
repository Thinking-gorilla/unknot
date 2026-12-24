"use client";

import { Button, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api, TYPE_NAMES } from "@/lib/api";
import { ListStatus, Toolbar, useAction, useList, type Named } from "./settings-kit";

// ── 공개 양식 ───────────────────────────────────────────────────

export type Form = { id: string; slug: string; name: string; customer: Named | null; fixedType: string | null; isActive: boolean; version: number; url: string };

export function FormsTab({ customers, onChange }: { customers: Named[]; onChange(): void }) {
  const list = useList<Form>("/admin/request-forms");
  const { run, banner, problem, busy } = useAction();
  const [draft, setDraft] = useState<{ slug: string; name: string; customerId: string; fixedType: string } | null>(null);
  return (
    <>
      {draft ? null : banner}
      <Toolbar>
        <Button size="md" onClick={() => setDraft({ slug: "", name: "", customerId: "", fixedType: "" })}>
          양식 만들기
        </Button>
      </Toolbar>
      <ListStatus list={list} empty="공개 양식이 없습니다. 양식을 만들면 로그인 없이 접수할 수 있는 주소가 생깁니다." />
      {list.items.length ? (
        <Table size="md" aria-label="공개 양식">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>접수 범위</TableHeader>
              <TableHeader>유형</TableHeader>
              <TableHeader>주소</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((form) => (
              <TableRow key={form.id}>
                <TableCell>{form.name}</TableCell>
                <TableCell>{form.customer?.name ?? "고객사 없음"}</TableCell>
                <TableCell>{form.fixedType ? TYPE_NAMES[form.fixedType] : "방문자가 선택"}</TableCell>
                <TableCell>
                  <a className="cds--link" href={form.url} target="_blank" rel="noreferrer">
                    /request/{form.slug}
                  </a>
                </TableCell>
                <TableCell>
                  <Tag type={form.isActive ? "green" : "gray"} size="sm">
                    {form.isActive ? "받는 중" : "닫힘"}
                  </Tag>
                </TableCell>
                <TableCell>
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      if (await run(() => api("PATCH", `/admin/request-forms/${form.id}`, { body: { expectedVersion: form.version, isActive: !form.isActive } }), form.isActive ? "양식을 닫았습니다." : "양식을 열었습니다.")) {
                        void list.reload();
                        onChange();
                      }
                    }}
                  >
                    {form.isActive ? "닫기" : "열기"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!draft}
        modalHeading="양식 만들기"
        primaryButtonText="만들기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!draft?.slug || !draft?.name || busy}
        onRequestClose={() => setDraft(null)}
        onRequestSubmit={async () => {
          if (!draft) return;
          const ok = await run(() => api("POST", "/admin/request-forms", { body: { slug: draft.slug, name: draft.name, customerId: draft.customerId || null, fixedType: draft.fixedType || null } }), "양식을 만들었습니다.");
          if (ok) {
            setDraft(null);
            void list.reload();
            onChange();
          }
        }}
      >
        {draft ? (
          <Stack gap={5}>
            {problem}
            <TextInput id="form-name" labelText="이름" helperText="방문자에게 보이는 제목입니다." maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <TextInput id="form-slug" labelText="주소" helperText="영문 소문자, 숫자, 하이픈 3 ~ 50자. 만든 뒤에는 바꿀 수 없습니다." value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value.toLowerCase() })} />
            <Select id="form-customer" labelText="접수 범위" helperText="고객사를 고르면 이 양식의 접수가 그 고객사의 티켓이 됩니다. 위젯에는 고객사가 있는 양식만 연결할 수 있습니다." value={draft.customerId} onChange={(e) => setDraft({ ...draft, customerId: e.target.value })}>
              <SelectItem value="" text="고객사 없음" />
              {customers.map((customer) => (
                <SelectItem key={customer.id} value={customer.id} text={customer.name} />
              ))}
            </Select>
            <Select id="form-type" labelText="유형" value={draft.fixedType} onChange={(e) => setDraft({ ...draft, fixedType: e.target.value })}>
              <SelectItem value="" text="방문자가 선택" />
              {Object.entries(TYPE_NAMES).map(([code, name]) => (
                <SelectItem key={code} value={code} text={`${name}만 받기`} />
              ))}
            </Select>
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}
