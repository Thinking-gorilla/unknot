"use client";

import { Button, InlineNotification, NumberInput, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Toggle } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import { Empty, useList, useUsersByRole, type Named } from "./settings-kit";
import { api, ApiFailure, failureText, minutesText, ROLE_NAMES } from "@/lib/api";
import { readTicketOptions } from "@/lib/options";

type Note = { kind: "success" | "error"; text: string };
type Team = Named & { isActive: boolean };
type StaffUser = { id: string; name: string; role: string; status: string; isServiceAccount: boolean; customer: Named | null };

/** 통째로 바꾸는 정책 목록 하나(API 명세 22.3~22.5). 읽고, 고치고, 한 번에 저장한다. */
function usePolicy<Row>(path: string) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () =>
      api<{ items: Row[] }>("GET", path).then(
        (data) => setRows(data.items),
        (failure) => setError(failureText(failure)),
      ),
    [path],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return { rows, setRows, error, load };
}

function SaveBar({ dirty, busy, onSave, onReset, note, onNote }: { dirty: boolean; busy: boolean; onSave(): void; onReset(): void; note: Note | null; onNote(): void }) {
  return (
    <>
      {note ? <InlineNotification className="mt-3" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={onNote} /> : null}
      <div className="mt-3 flex gap-2">
        <Button size="md" disabled={!dirty || busy} onClick={onSave}>
          {busy ? "저장하는 중…" : "저장"}
        </Button>
        <Button size="md" kind="ghost" disabled={!dirty || busy} onClick={onReset}>
          고친 내용 되돌리기
        </Button>
      </div>
    </>
  );
}

const fieldsText = (failure: unknown, names: Record<string, string>) =>
  failure instanceof ApiFailure && failure.fields.length
    ? failure.fields.map((f) => `${names[f.field] ?? f.field}: ${f.code === "DUPLICATE" ? "같은 대상이 두 번 있습니다" : f.code === "NOT_ALLOWED" ? "고를 수 없는 값입니다" : "값을 확인해 주세요"}`).join(" · ")
    : failureText(failure);

// ── 무응답 종료 ─────────────────────────────────────────────────

type ResolutionRow = { customer: Named | null; enabled: boolean; days: number };

function ResolutionPolicies({ customers }: { customers: Named[] }) {
  const { rows: saved, error, load } = usePolicy<ResolutionRow>("/admin/config/resolution-policies");
  const [rows, setRows] = useState<ResolutionRow[] | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState("");
  const current = rows ?? saved;
  if (error) return <InlineNotification kind="error" lowContrast hideCloseButton title={error} />;
  if (!current) return <SkeletonText paragraph lineCount={3} />;
  const base = current.find((r) => !r.customer);
  const list: ResolutionRow[] = base ? current : [{ customer: null, enabled: false, days: 7 }, ...current];
  const dirty = JSON.stringify(list) !== JSON.stringify(saved && (saved.find((r) => !r.customer) ? saved : [{ customer: null, enabled: false, days: 7 }, ...saved]));
  const change = (index: number, patch: Partial<ResolutionRow>) => setRows(list.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const free = customers.filter((c) => !list.some((r) => r.customer?.id === c.id));

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      await api("PUT", "/admin/config/resolution-policies", { body: { items: list.map((r) => ({ customerId: r.customer?.id ?? null, enabled: r.enabled, days: r.days })) } });
      await load();
      setRows(null);
      setNote({ kind: "success", text: "무응답 종료 정책을 저장했습니다. 워커가 15분마다 해결 상태 티켓에 적용합니다." });
    } catch (failure) {
      setNote({ kind: "error", text: fieldsText(failure, { customerId: "고객사", days: "기간" }) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10" aria-labelledby="resolution-heading">
      <h2 id="resolution-heading" className="text-base font-semibold">
        해결 뒤 무응답 종료
      </h2>
      <p className="mb-3 mt-1 text-sm text-(--cds-text-secondary)">
        해결 안내 뒤 요청자가 확인하지 않으면 정한 날수 뒤 자동으로 종료합니다. 고객사 줄이 있으면 그 고객사에는 그 줄을, 없으면 조직 기본을 씁니다. 꺼 두면 자동 종료하지 않습니다.
      </p>
      <Table size="md" aria-label="무응답 종료 정책">
        <TableHead>
          <TableRow>
            <TableHeader>적용 대상</TableHeader>
            <TableHeader>자동 종료</TableHeader>
            <TableHeader>해결 뒤 날수</TableHeader>
            <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {list.map((row, index) => (
            <TableRow key={row.customer?.id ?? "base"}>
              <TableCell>{row.customer ? row.customer.name : <strong>조직 기본</strong>}</TableCell>
              <TableCell>
                <Toggle id={`res-enabled-${index}`} size="sm" labelText="자동 종료" hideLabel labelA="끔" labelB="켬" toggled={row.enabled} onToggle={(on) => change(index, { enabled: on })} />
              </TableCell>
              <TableCell>
                <NumberInput
                  id={`res-days-${index}`}
                  label="날수"
                  hideLabel
                  size="sm"
                  min={1}
                  max={90}
                  value={row.days}
                  invalidText="1~90일"
                  onChange={(_, { value }) => change(index, { days: Math.max(1, Math.min(90, Number(value) || 1)) })}
                />
              </TableCell>
              <TableCell>
                {row.customer ? (
                  <Button kind="ghost" size="sm" onClick={() => setRows(list.filter((_, i) => i !== index))}>
                    빼기
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {free.length ? (
        <div className="mt-3 flex items-end gap-2">
          <div className="w-64">
            <Select id="res-add" labelText="고객사별 정책 더하기" size="md" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <SelectItem value="" text="고객사 고르기" />
              {free.map((c) => (
                <SelectItem key={c.id} value={c.id} text={c.name} />
              ))}
            </Select>
          </div>
          <Button
            kind="tertiary"
            size="md"
            disabled={!adding}
            onClick={() => {
              const customer = free.find((c) => c.id === adding);
              if (customer) setRows([...list, { customer, enabled: true, days: base?.days ?? 7 }]);
              setAdding("");
            }}
          >
            더하기
          </Button>
        </div>
      ) : null}
      <SaveBar dirty={dirty} busy={busy} note={note} onNote={() => setNote(null)} onSave={() => void save()} onReset={() => setRows(null)} />
    </section>
  );
}

// ── 팀 OLA ──────────────────────────────────────────────────────

type OlaRow = { team: Named; targetMinutes: number; calendar: Named | null; isActive: boolean };

function OlaPolicies() {
  const { rows: saved, error, load } = usePolicy<OlaRow>("/admin/config/ola-policies");
  const teams = useList<Team>("/admin/teams");
  const [calendars, setCalendars] = useState<Named[]>([]);
  const [rows, setRows] = useState<OlaRow[] | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState("");
  useEffect(() => {
    api<Named[] | { items: Named[] }>("GET", "/admin/calendars").then((data) => setCalendars(Array.isArray(data) ? data : data.items), () => undefined);
  }, []);
  const list = rows ?? saved;
  if (error) return <InlineNotification kind="error" lowContrast hideCloseButton title={error} />;
  if (!list) return <SkeletonText paragraph lineCount={3} />;
  const dirty = JSON.stringify(list) !== JSON.stringify(saved);
  const change = (index: number, patch: Partial<OlaRow>) => setRows(list.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const free = teams.items.filter((t) => t.isActive && !list.some((r) => r.team.id === t.id));

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      await api("PUT", "/admin/config/ola-policies", { body: { items: list!.map((r) => ({ teamId: r.team.id, targetMinutes: r.targetMinutes, calendarId: r.calendar?.id ?? null, isActive: r.isActive })) } });
      await load();
      setRows(null);
      setNote({ kind: "success", text: "OLA 정책을 저장했습니다. 지금부터 여는 팀 구간에 적용합니다." });
    } catch (failure) {
      setNote({ kind: "error", text: fieldsText(failure, { teamId: "팀", calendarId: "영업 캘린더", targetMinutes: "목표" }) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10" aria-labelledby="ola-heading">
      <h2 id="ola-heading" className="text-base font-semibold">
        팀 처리 목표(OLA)
      </h2>
      <p className="mb-3 mt-1 text-sm text-(--cds-text-secondary)">팀이 티켓을 맡은 뒤 넘기거나 끝낼 때까지의 내부 목표입니다. 팀이 바뀌면 구간을 새로 엽니다. 정책이 없는 팀은 목표 없이 구간만 남깁니다. 고객 SLA와 따로 셉니다.</p>
      {list.length === 0 ? (
        <Empty text="OLA 정책이 없습니다. 팀을 골라 더하세요." />
      ) : (
        <Table size="md" aria-label="OLA 정책">
          <TableHead>
            <TableRow>
              <TableHeader>팀</TableHeader>
              <TableHeader>목표(분)</TableHeader>
              <TableHeader>업무 시간</TableHeader>
              <TableHeader>사용</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.map((row, index) => (
              <TableRow key={row.team.id}>
                <TableCell>{row.team.name}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <NumberInput
                      id={`ola-min-${index}`}
                      label="목표(분)"
                      hideLabel
                      size="sm"
                      min={1}
                      max={525600}
                      step={30}
                      value={row.targetMinutes}
                      onChange={(_, { value }) => change(index, { targetMinutes: Math.max(1, Number(value) || 1) })}
                    />
                    <span className="whitespace-nowrap text-xs text-(--cds-text-helper)">{minutesText(row.targetMinutes)}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <Select
                    id={`ola-cal-${index}`}
                    labelText="영업 캘린더"
                    hideLabel
                    size="sm"
                    value={row.calendar?.id ?? ""}
                    onChange={(e) => change(index, { calendar: calendars.find((c) => c.id === e.target.value) ?? null })}
                  >
                    <SelectItem value="" text="조직 기본 시간표" />
                    {calendars.map((c) => (
                      <SelectItem key={c.id} value={c.id} text={c.name} />
                    ))}
                  </Select>
                </TableCell>
                <TableCell>
                  <Toggle id={`ola-active-${index}`} size="sm" labelText="사용" hideLabel labelA="끔" labelB="켬" toggled={row.isActive} onToggle={(on) => change(index, { isActive: on })} />
                </TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" onClick={() => setRows(list.filter((_, i) => i !== index))}>
                    빼기
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {free.length ? (
        <div className="mt-3 flex items-end gap-2">
          <div className="w-64">
            <Select id="ola-add" labelText="팀 더하기" size="md" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <SelectItem value="" text="팀 고르기" />
              {free.map((t) => (
                <SelectItem key={t.id} value={t.id} text={t.name} />
              ))}
            </Select>
          </div>
          <Button
            kind="tertiary"
            size="md"
            disabled={!adding}
            onClick={() => {
              const team = free.find((t) => t.id === adding);
              if (team) setRows([...list, { team: { id: team.id, name: team.name }, targetMinutes: 240, calendar: null, isActive: true }]);
              setAdding("");
            }}
          >
            더하기
          </Button>
        </div>
      ) : null}
      <SaveBar dirty={dirty} busy={busy} note={note} onNote={() => setNote(null)} onSave={() => void save()} onReset={() => setRows(null)} />
    </section>
  );
}

// ── 사전 승인 ───────────────────────────────────────────────────

type ApprovalRow = { subtype: { code: string; name: string }; approver: Named; isActive: boolean };
const APPROVER_ROLES = ["admin", "agent", "customer_admin"];

function ApprovalPolicies() {
  const { rows: saved, error, load } = usePolicy<ApprovalRow>("/admin/config/approval-policies");
  // 서버에서 역할·상태로 걸러 끝까지 읽는다(최근 100명만 읽으면 승인자가 빠질 수 있다).
  const users = useUsersByRole<StaffUser>(APPROVER_ROLES, true);
  const [subtypes, setSubtypes] = useState<{ code: string; name: string }[]>([]);
  const [rows, setRows] = useState<ApprovalRow[] | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState("");
  useEffect(() => {
    readTicketOptions().then((o) => setSubtypes(o.subtypes), () => undefined);
  }, []);
  const list = rows ?? saved;
  if (error) return <InlineNotification kind="error" lowContrast hideCloseButton title={error} />;
  if (!list) return <SkeletonText paragraph lineCount={3} />;
  const dirty = JSON.stringify(list) !== JSON.stringify(saved);
  const approvers = users.items.filter((u) => !u.isServiceAccount);
  const change = (index: number, patch: Partial<ApprovalRow>) => setRows(list.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const free = subtypes.filter((s) => !list.some((r) => r.subtype.code === s.code));

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      await api("PUT", "/admin/config/approval-policies", { body: { items: list!.map((r) => ({ subtype: r.subtype.code, approverId: r.approver.id, isActive: r.isActive })) } });
      await load();
      setRows(null);
      setNote({ kind: "success", text: "승인 정책을 저장했습니다. 지금부터 접수하거나 재분류하는 서비스 요청에 적용합니다." });
    } catch (failure) {
      setNote({ kind: "error", text: fieldsText(failure, { subtype: "세부 유형", approverId: "승인자" }) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10" aria-labelledby="approval-policy-heading">
      <h2 id="approval-policy-heading" className="text-base font-semibold">
        서비스 요청 사전 승인
      </h2>
      <p className="mb-3 mt-1 text-sm text-(--cds-text-secondary)">
        세부 유형마다 승인자를 정하면, 그 요청은 승인 전까지 처리 시작·이관·해결형 처분을 할 수 없습니다. 승인자는 관리자·담당자·고객사 관리자 가운데 활성 계정입니다. 승인자가 3영업일 안에 판단하지 않거나 비활성이면 관리자가 대신 판단할 수 있습니다.
      </p>
      {list.length === 0 ? (
        <Empty text="승인 정책이 없습니다. 세부 유형을 골라 더하세요." />
      ) : (
        <Table size="md" aria-label="승인 정책">
          <TableHead>
            <TableRow>
              <TableHeader>세부 유형</TableHeader>
              <TableHeader>승인자</TableHeader>
              <TableHeader>사용</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.map((row, index) => {
              const missing = !approvers.some((u) => u.id === row.approver.id);
              return (
                <TableRow key={row.subtype.code}>
                  <TableCell>{row.subtype.name}</TableCell>
                  <TableCell>
                    <Select
                      id={`appr-user-${index}`}
                      labelText="승인자"
                      hideLabel
                      size="sm"
                      value={row.approver.id}
                      invalid={missing && users.items.length > 0}
                      invalidText="비활성이거나 승인자가 될 수 없는 계정입니다."
                      onChange={(e) => {
                        const user = approvers.find((u) => u.id === e.target.value);
                        if (user) change(index, { approver: { id: user.id, name: user.name } });
                      }}
                    >
                      {missing ? <SelectItem value={row.approver.id} text={`${row.approver.name} (고를 수 없음)`} /> : null}
                      {approvers.map((u) => (
                        <SelectItem key={u.id} value={u.id} text={`${u.name} · ${ROLE_NAMES[u.role] ?? u.role}${u.customer ? ` · ${u.customer.name}` : ""}`} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Toggle id={`appr-active-${index}`} size="sm" labelText="사용" hideLabel labelA="끔" labelB="켬" toggled={row.isActive} onToggle={(on) => change(index, { isActive: on })} />
                  </TableCell>
                  <TableCell>
                    <Button kind="ghost" size="sm" onClick={() => setRows(list.filter((_, i) => i !== index))}>
                      빼기
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {free.length && approvers.length ? (
        <div className="mt-3 flex items-end gap-2">
          <div className="w-64">
            <Select id="appr-add" labelText="세부 유형 더하기" size="md" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <SelectItem value="" text="세부 유형 고르기" />
              {free.map((s) => (
                <SelectItem key={s.code} value={s.code} text={s.name} />
              ))}
            </Select>
          </div>
          <Button
            kind="tertiary"
            size="md"
            disabled={!adding}
            onClick={() => {
              const subtype = free.find((s) => s.code === adding);
              const first = approvers.find((u) => u.role === "admin") ?? approvers[0];
              if (subtype && first) setRows([...list, { subtype, approver: { id: first.id, name: first.name }, isActive: true }]);
              setAdding("");
            }}
          >
            더하기
          </Button>
        </div>
      ) : null}
      <SaveBar dirty={dirty} busy={busy} note={note} onNote={() => setNote(null)} onSave={() => void save()} onReset={() => setRows(null)} />
    </section>
  );
}

/** 처리 정책: 무응답 종료(F-17), 팀 OLA(F-21), 사전 승인(F-22). 정책마다 통째로 저장한다. */
export function PoliciesTab({ customers }: { customers: Named[] }) {
  return (
    <div className="max-w-5xl">
      <ResolutionPolicies customers={customers} />
      <OlaPolicies />
      <ApprovalPolicies />
    </div>
  );
}
