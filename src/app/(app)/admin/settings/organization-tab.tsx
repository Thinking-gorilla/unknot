"use client";

import { Button, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import { ListLoading, LoadError } from "@/components/list-state";
import { ScrollableRegion } from "@/components/scrollable-region";
import { api, dateTime, failureText, fieldText, MAIL_KIND_NAMES } from "@/lib/api";
import { ListMore, ListStatus, timeZones, useAction, useList, type Guard } from "./settings-kit";
import { MAIL_STATE } from "./users-tab";

// ── 조직과 메일 ─────────────────────────────────────────────────

type Mail = { id: string; kind: string; toEmail: string; status: string; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null };
const MAIL_KIND = MAIL_KIND_NAMES;

export type Organization = { name: string; timezone: string; waitingReminderDays: number; waitingCloseDays: number; reopenRequestDays: number };
type OrgForm = { name: string; timezone: string; waitingReminderDays: string; waitingCloseDays: string; reopenRequestDays: string };

export function OrganizationTab({ guarded }: { guarded: Guard }) {
  const [org, setOrg] = useState<OrgForm | null>(null);
  const [loadError, setLoadError] = useState("");
  // 기록은 계속 쌓인다. 한 장씩 읽고 "더 보기"로 잇는다.
  const mails = useList<Mail>("/admin/mail-deliveries?limit=50", { paged: true });
  const { run, banner, failure, busy } = useAction();
  const load = useCallback(
    () =>
      api<Organization>("GET", "/admin/organization").then(
        (row) => {
          setOrg({
            name: row.name,
            timezone: row.timezone,
            waitingReminderDays: String(row.waitingReminderDays),
            waitingCloseDays: String(row.waitingCloseDays),
            reopenRequestDays: String(row.reopenRequestDays),
          });
          setLoadError("");
        },
        (problem) => setLoadError(failureText(problem)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!org) return loadError ? <LoadError text={loadError} onRetry={() => void load()} /> : <ListLoading lines={5} />;
  const num = (value: string) => (/^\d+$/.test(value) ? Number(value) : NaN);
  const reminder = num(org.waitingReminderDays);
  const close = num(org.waitingCloseDays);
  const reopen = num(org.reopenRequestDays);
  const problems = {
    waitingReminderDays: !(reminder >= 1 && reminder <= 60) ? "1에서 60 사이로 적어 주세요." : undefined,
    waitingCloseDays: !(close >= 2 && close <= 90) ? "2에서 90 사이로 적어 주세요." : close <= reminder ? "다시 알림보다 길어야 합니다." : undefined,
    reopenRequestDays: !(reopen >= 1 && reopen <= 90) ? "1에서 90 사이로 적어 주세요." : undefined,
  };
  const serverProblem = (name: string) => fieldText(failure?.fieldCode(name));
  const days = (name: keyof typeof problems, label: string, helper: string) => (
    <TextInput
      id={`org-${name}`}
      labelText={label}
      helperText={helper}
      inputMode="numeric"
      value={org[name]}
      invalid={!!problems[name] || !!serverProblem(name)}
      invalidText={problems[name] ?? serverProblem(name)}
      onChange={(e) => setOrg({ ...org, [name]: e.target.value.replace(/\D/g, "") })}
    />
  );
  return (
    <>
      {banner}
      <div className="max-w-xl">
        <Stack gap={5}>
          <TextInput id="org-name" labelText="조직 이름" helperText="초대 메일과 화면에 보입니다." maxLength={100} value={org.name} onChange={(e) => setOrg({ ...org, name: e.target.value })} />
          <Select id="org-timezone" labelText="시간대" helperText="운영 현황의 오늘·최근 7일과 투입시간의 작업일을 이 시간대로 셉니다." value={org.timezone} onChange={(e) => setOrg({ ...org, timezone: e.target.value })}>
            {timeZones(org.timezone).map((zone) => (
              <SelectItem key={zone} value={zone} text={zone} />
            ))}
          </Select>
          <h2 className="text-base font-semibold">답변 대기와 종료</h2>
          {days("waitingReminderDays", "다시 알림 (일)", "답변 대기에서 요청자가 이 일수 동안 답하지 않으면 한 번 더 알립니다. 1 ~ 60일.")}
          {days("waitingCloseDays", "무응답 종료 (일)", "답변 대기가 이 일수를 넘기면 요청자 무응답으로 종료합니다. 고객사마다 따로 정할 수 있습니다. 2 ~ 90일.")}
          {days("reopenRequestDays", "재오픈 요청 기간 (일)", "종료 뒤 이 일수 안에 요청자가 답하면 재오픈 요청으로 받습니다. 1 ~ 90일.")}
          <div>
            <Button
              disabled={!org.name.trim() || Object.values(problems).some(Boolean) || busy}
              onClick={() =>
                void run(
                  () =>
                    guarded(() =>
                      api("PATCH", "/admin/organization", {
                        body: { name: org.name.trim(), timezone: org.timezone, waitingReminderDays: reminder, waitingCloseDays: close, reopenRequestDays: reopen },
                      }),
                    ),
                  "저장했습니다.",
                )
              }
            >
              저장
            </Button>
          </div>
        </Stack>
      </div>
      <h2 className="mb-2 mt-10 text-lg font-semibold">메일 발송 기록</h2>
      <ListStatus list={mails} empty="보낸 메일이 없습니다." />
      {mails.items.length ? (
        <ScrollableRegion label="메일 발송 기록 가로 스크롤">
          <Table size="md" aria-label="메일 발송 기록">
            <TableHead>
              <TableRow>
                <TableHeader>종류</TableHeader>
                <TableHeader>받는 사람</TableHeader>
                <TableHeader>상태</TableHeader>
                <TableHeader>시도</TableHeader>
                <TableHeader>만든 시각</TableHeader>
                <TableHeader>오류</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {mails.items.map((mail) => (
                <TableRow key={mail.id}>
                  <TableCell>{MAIL_KIND[mail.kind] ?? mail.kind}</TableCell>
                  <TableCell>{mail.toEmail}</TableCell>
                  <TableCell>
                    <Tag type={mail.status === "sent" ? "green" : mail.status === "failed" ? "red" : "blue"} size="sm">
                      {MAIL_STATE[mail.status] ?? mail.status}
                    </Tag>
                  </TableCell>
                  <TableCell>{mail.attempts}</TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(mail.createdAt)}</TableCell>
                  <TableCell>{mail.lastError ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollableRegion>
      ) : null}
      <ListMore list={mails} />
    </>
  );
}
