"use client";

import { Button, InlineNotification, Select, SelectItem, SkeletonText, Stack, Tag, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ResultToast, type ResultNotice } from "@/components/result-toast";
import { api, dateTime, failureText } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { OPS_AUTOMATION_LABELS, OPS_AUTOMATION_TRIGGERS } from "@/lib/ops-automation";

type Trigger = (typeof OPS_AUTOMATION_TRIGGERS)[number];
type Rule = { id: string; name: string; trigger: Trigger; active: boolean; version: number;
  recipientId: string; recipientName: string; projectId: string | null; projectName: string | null };
type Run = { ruleId: string; ruleName: string; ticketId: string; revision: string; number: string;
  status: "sent" | "skipped" | "failed"; reason: string | null; occurredAt: string };
type Data = { rules: Rule[]; runs: Run[] };

const PATH = "/admin/ops-automation";
const STATUS = { sent: "알림 기록", skipped: "건너뜀", failed: "실패" };
const STATUS_TAG = { sent: "green", skipped: "gray", failed: "red" } as const;

export function OpsAutomationSettings() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<Rule | "new" | null>(null);
  const [notice, setNotice] = useState<ResultNotice | null>(null);
  const reload = useCallback(() => api<Data>("GET", PATH).then(
    (next) => { setData(next); setError(""); },
    (failure) => setError(failureText(failure)),
  ), []);
  useEffect(() => { void reload(); }, [reload]);

  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">반복 업무 자동화</h2>
        <p className="mt-1 text-sm text-(--cds-text-secondary)">작업 서버가 5분마다 활성 규칙을 확인합니다.</p>
      </div>
      <Button size="sm" onClick={() => setEditor("new")}>규칙 등록</Button>
    </div>
    {error ? <InlineNotification kind="error" title={error} hideCloseButton /> : null}
    {!data && !error ? <SkeletonText paragraph lineCount={3} /> : null}
    {data?.rules.length === 0 ? <p className="text-sm text-(--cds-text-secondary)">등록한 규칙이 없습니다.</p> : null}
    {data?.rules.length ? <ul className="divide-y divide-app-border rounded-md border border-app-border">
      {data.rules.map((rule) => <li key={rule.id} className="flex flex-wrap justify-between gap-3 p-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-medium">{rule.name}<Tag type={rule.active ? "green" : "gray"}>{rule.active ? "활성" : "중지"}</Tag></p>
          <p className="mt-1 break-words text-sm">{OPS_AUTOMATION_LABELS[rule.trigger]}</p>
          <p className="mt-1 break-words text-xs text-(--cds-text-secondary)">{rule.projectName ?? "조직 전체"} · {rule.recipientName}</p>
        </div>
        <Button size="sm" kind="tertiary" aria-label={`${rule.name} 수정`} onClick={() => setEditor(rule)}>수정</Button>
      </li>)}
    </ul> : null}
    <section aria-label="최근 자동화 실행">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="font-semibold">최근 실행</h3>
        <Button size="sm" kind="ghost" onClick={() => void reload()}>새로고침</Button>
      </div>
      {data?.runs.length === 0 ? <p className="text-sm text-(--cds-text-secondary)">기록된 실행이 없습니다.</p> : null}
      <ul className="divide-y divide-app-border">
        {data?.runs.map((run) => <li key={`${run.ruleId}:${run.ticketId}:${run.revision}`} className="py-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <Tag size="sm" type={STATUS_TAG[run.status]}>{STATUS[run.status]}</Tag>
            <span>{run.ruleName}</span>
            <Link className="cds--link" href={`/ops/tickets/${run.ticketId}`}>{run.number}</Link>
            <time dateTime={run.occurredAt} className="text-xs text-(--cds-text-secondary)">{dateTime(run.occurredAt)}</time>
          </div>
          {run.reason ? <p className="mt-1 text-xs text-(--cds-text-secondary)">{run.reason}</p> : null}
        </li>)}
      </ul>
    </section>
    {editor ? <RuleEditor rule={editor === "new" ? null : editor} onClose={() => setEditor(null)} onSaved={async () => {
      setEditor(null);
      await reload();
      setNotice({ kind: "success", text: "자동화 규칙을 저장했습니다." });
    }} /> : null}
    <ResultToast notice={notice} onDismiss={() => setNotice(null)} />
  </div>;
}

function RuleEditor({ rule, onClose, onSaved }: { rule: Rule | null; onClose(): void; onSaved(): Promise<void> }) {
  const { staff } = useTicketOptions();
  const [name, setName] = useState(rule?.name ?? "");
  const [trigger, setTrigger] = useState<Trigger>(rule?.trigger ?? "sla_unassigned");
  const [project, setProject] = useState(rule?.projectId ?? "");
  const [recipient, setRecipient] = useState(rule?.recipientId ?? "");
  const [active, setActive] = useState(rule?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy || !name.trim() || !recipient) return;
    setBusy(true);
    setError("");
    try {
      const fields = { name, trigger, projectId: project || null, recipientId: recipient, isActive: active };
      if (rule) await api("PATCH", `${PATH}/${rule.id}`, { body: { ...fields, expectedVersion: rule.version } });
      else await api("POST", PATH, { body: fields });
      await onSaved();
    } catch (failure) { setError(failureText(failure)); setBusy(false); }
  }
  return <Modal open modalHeading={rule ? "자동화 규칙 수정" : "자동화 규칙 등록"}
    secondaryButtonText="취소" primaryButtonText="규칙 저장" primaryButtonDisabled={busy || !recipient || !name.trim()}
    onRequestClose={() => { if (!busy) onClose(); }} onRequestSubmit={() => void save()}>
    <Stack gap={4}>
      {error ? <InlineNotification kind="error" title={error} hideCloseButton /> : null}
      <TextInput id="ops-rule-name" labelText="규칙 이름" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
      <Select id="ops-rule-trigger" labelText="자동화 조건과 동작" value={trigger} onChange={(event) => setTrigger(event.target.value as Trigger)}>
        {OPS_AUTOMATION_TRIGGERS.map((value) => <SelectItem key={value} value={value} text={OPS_AUTOMATION_LABELS[value]} />)}
      </Select>
      <Select id="ops-rule-project" labelText="적용 범위" value={project} onChange={(event) => setProject(event.target.value)}>
        <SelectItem value="" text="조직 전체" />
        {rule?.projectId && !staff.projects.some((item) => item.id === rule.projectId) ? <SelectItem value={rule.projectId} text={rule.projectName ?? "기존 프로젝트"} /> : null}
        {staff.projects.map((item) => <SelectItem key={item.id} value={item.id} text={item.name} />)}
      </Select>
      <Select id="ops-rule-recipient" labelText="알림 받을 직원" value={recipient} onChange={(event) => setRecipient(event.target.value)}
        helperText="티켓을 열람할 권한이 있는 직원에게 알림을 보냅니다.">
        <SelectItem value="" text="직원을 선택하세요" />
        {rule && !staff.people.some((item) => item.id === rule.recipientId) ? <SelectItem value={rule.recipientId} text={rule.recipientName} /> : null}
        {staff.people.map((item) => <SelectItem key={item.id} value={item.id} text={item.name} />)}
      </Select>
      <Select id="ops-rule-state" labelText="활성 상태" value={active ? "on" : "off"} onChange={(event) => setActive(event.target.value === "on")}>
        <SelectItem value="on" text="활성" /><SelectItem value="off" text="중지" />
      </Select>
    </Stack>
  </Modal>;
}
