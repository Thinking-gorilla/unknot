"use client";

import { Button, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Organization } from "./organization-tab";
import { ListStatus, Toolbar, useAction, useList, type Named } from "./settings-kit";

// ── 고객사 ──────────────────────────────────────────────────────

export type Customer = Named & { isActive: boolean; userCount: number; waitingCloseDays: number | null };

export function CustomersTab({ onChange }: { onChange(): void }) {
  const list = useList<Customer>("/admin/customers?limit=100");
  const { run, banner, problem, busy } = useAction();
  const [name, setName] = useState("");
  const [edit, setEdit] = useState<{ customer: Customer; name: string; days: string } | null>(null);
  const [orgDays, setOrgDays] = useState<number | null>(null);
  useEffect(() => {
    api<Organization>("GET", "/admin/organization").then((org) => setOrgDays(org.waitingCloseDays), () => undefined);
  }, []);
  const after = () => {
    void list.reload();
    onChange();
  };
  const days = edit?.days.trim() ?? "";
  const daysOk = days === "" || (/^\d+$/.test(days) && Number(days) >= 2 && Number(days) <= 90);
  return (
    <>
      {edit ? null : banner}
      <Toolbar>
        <div className="w-72">
          <TextInput id="customer-name" labelText="새 고객사 이름" size="md" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim() || busy}
          onClick={async () => {
            if (await run(() => api("POST", "/admin/customers", { body: { name } }), "고객사를 만들었습니다.")) {
              setName("");
              after();
            }
          }}
        >
          추가
        </Button>
      </Toolbar>
      <ListStatus list={list} empty="고객사가 없습니다. 고객을 초대하려면 먼저 고객사를 만드세요." />
      {list.items.length ? (
        <Table size="md" aria-label="고객사">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>계정 수</TableHeader>
              <TableHeader>무응답 종료</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((customer) => (
              <TableRow key={customer.id}>
                <TableCell>{customer.name}</TableCell>
                <TableCell>{customer.userCount}</TableCell>
                <TableCell>{customer.waitingCloseDays ? `${customer.waitingCloseDays}일` : `조직 기본${orgDays ? ` (${orgDays}일)` : ""}`}</TableCell>
                <TableCell>
                  <Tag type={customer.isActive ? "green" : "gray"} size="sm">
                    {customer.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button kind="ghost" size="sm" onClick={() => setEdit({ customer, name: customer.name, days: customer.waitingCloseDays ? String(customer.waitingCloseDays) : "" })}>
                    편집
                  </Button>
                  <Button kind="ghost" size="sm" disabled={busy} onClick={async () => (await run(() => api("PATCH", `/admin/customers/${customer.id}`, { body: { isActive: !customer.isActive } }), customer.isActive ? "비활성으로 바꿨습니다. 새 접수를 받지 않습니다." : "다시 활성으로 바꿨습니다.")) && after()}>
                    {customer.isActive ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!edit}
        modalHeading={`${edit?.customer.name ?? ""} 편집`}
        primaryButtonText="저장"
        secondaryButtonText="취소"
        primaryButtonDisabled={!edit?.name.trim() || !daysOk || busy}
        onRequestClose={() => setEdit(null)}
        onRequestSubmit={async () => {
          if (!edit) return;
          const body: Record<string, unknown> = {};
          if (edit.name.trim() !== edit.customer.name) body.name = edit.name.trim();
          const next = days === "" ? null : Number(days);
          if (next !== edit.customer.waitingCloseDays) body.waitingCloseDays = next;
          if (await run(() => api("PATCH", `/admin/customers/${edit.customer.id}`, { body }), "고객사를 저장했습니다.")) {
            setEdit(null);
            after();
          }
        }}
      >
        {edit ? (
          <Stack gap={5}>
            {problem}
            <TextInput id="customer-edit-name" labelText="이름" maxLength={100} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            <TextInput
              id="customer-edit-days"
              labelText="무응답 종료일 (선택)"
              helperText={`답변 대기에서 요청자가 이 일수 동안 답하지 않으면 종료합니다. 2 ~ 90일. 비우면 조직 기본값${orgDays ? `(${orgDays}일)` : ""}을 씁니다. 다시 알림은 조직 설정을 따릅니다.`}
              inputMode="numeric"
              value={edit.days}
              invalid={!daysOk}
              invalidText="2에서 90 사이의 일수를 적거나 비워 두세요."
              onChange={(e) => setEdit({ ...edit, days: e.target.value.replace(/\D/g, "") })}
            />
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}
