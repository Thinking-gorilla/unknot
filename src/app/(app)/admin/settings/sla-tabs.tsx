"use client";

import { Button, InlineNotification, NumberInput, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, CONFLICT_TEXT, failureText, fieldText, isConflict, minutesText, PRIORITY_NAMES } from "@/lib/api";
import { Empty, timeZones, Toolbar, useList, useUsersByRole, type Named } from "./settings-kit";

/** 배열 또는 { items } 로 오는 목록을 읽는다. */
function useArray<T>(path: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(
    () =>
      api<T[] | { items: T[] }>("GET", path).then(
        (list) => {
          setItems(Array.isArray(list) ? list : list.items);
          setError("");
        },
        (failure) => setError(failureText(failure)),
      ),
    [path],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  return { items, error, reload };
}

type Note = { kind: "success" | "error" | "warning"; text: string } | null;
const NoteBanner = ({ note, onClose }: { note: Note; onClose(): void }) =>
  note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={onClose} /> : null;

/** 422 필드 오류를 한 줄로. */
const fieldsLine = (failure: unknown, names: Record<string, string>) =>
  failure instanceof ApiFailure && failure.fields.length ? failure.fields.map((f) => `${names[f.field.split(".")[0]] ?? f.field}: ${fieldText(f.code)}`).join(" ") : "";

// ── 영업 캘린더 (API 명세 18.1, 코드·상태 정의서 14.1) ───────────

type Interval = { start: string; end: string };
type Calendar = { id: string; name: string; timezone: string; hours: Interval[][]; holidays: { date: string; name: string }[]; version: number };
type CalendarForm = { id?: string; version?: number; name: string; timezone: string; hours: Interval[][]; holidays: { key: string; date: string; name: string }[] };

const DAYS = ["월", "화", "수", "목", "금", "토", "일"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DEFAULT_HOURS: Interval[][] = [0, 1, 2, 3, 4, 5, 6].map((day) => (day < 5 ? [{ start: "09:00", end: "18:00" }] : []));
const newKeyOf = () => Math.random().toString(36).slice(2);

/** 하루 구간의 문제. 형식, 시작 < 끝, 겹침. */
function dayProblem(intervals: Interval[]) {
  if (intervals.some((i) => !HHMM.test(i.start) || !HHMM.test(i.end))) return "시각은 09:00처럼 HH:MM으로 적으세요(끝은 24:00까지).";
  if (intervals.some((i) => i.start >= i.end)) return "시작이 끝보다 빨라야 합니다.";
  const sorted = [...intervals].sort((a, b) => a.start.localeCompare(b.start));
  if (sorted.some((i, n) => n > 0 && i.start < sorted[n - 1].end)) return "구간이 겹칩니다.";
  return "";
}

const hoursSummary = (hours: Interval[][]) => {
  // 같은 시간대인 요일을 묶어 "월~금 09:00–18:00"처럼.
  const label = (day: Interval[]) => (day.length ? day.map((i) => `${i.start}–${i.end}`).join(", ") : "");
  const groups: { from: number; to: number; text: string }[] = [];
  hours.forEach((day, n) => {
    const text = label(day);
    const last = groups[groups.length - 1];
    if (last && last.text === text && last.to === n - 1) last.to = n;
    else groups.push({ from: n, to: n, text });
  });
  const open = groups.filter((g) => g.text);
  return open.length ? open.map((g) => `${DAYS[g.from]}${g.to > g.from ? `~${DAYS[g.to]}` : ""} ${g.text}`).join(" · ") : "영업시간 없음";
};

const CALENDAR_FIELDS: Record<string, string> = { name: "이름", timezone: "시간대", hours: "영업시간", holidays: "휴일" };

export function CalendarsTab() {
  const list = useArray<Calendar>("/admin/calendars");
  const [note, setNote] = useState<Note>(null);
  const [form, setForm] = useState<CalendarForm | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const open = (calendar?: Calendar) => {
    setFormError("");
    setForm(
      calendar
        ? { id: calendar.id, version: calendar.version, name: calendar.name, timezone: calendar.timezone, hours: calendar.hours.map((d) => d.map((i) => ({ ...i }))), holidays: calendar.holidays.map((h) => ({ key: newKeyOf(), ...h })) }
        : { name: "", timezone: "Asia/Seoul", hours: DEFAULT_HOURS.map((d) => d.map((i) => ({ ...i }))), holidays: [] },
    );
  };

  const problems = form ? form.hours.map(dayProblem) : [];
  const holidayDup = form ? new Set(form.holidays.map((h) => h.date).filter((d, n, all) => d && all.indexOf(d) !== n)) : new Set<string>();
  const holidayBad = form ? form.holidays.some((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h.date) || !h.name.trim()) : false;
  const valid = !!form && !!form.name.trim() && problems.every((p) => !p) && holidayDup.size === 0 && !holidayBad;

  const setDay = (day: number, intervals: Interval[]) => form && setForm({ ...form, hours: form.hours.map((d, n) => (n === day ? intervals : d)) });

  async function save() {
    if (!form) return;
    setBusy(true);
    setFormError("");
    const body = { name: form.name.trim(), timezone: form.timezone, hours: form.hours, holidays: form.holidays.map(({ date, name }) => ({ date, name: name.trim() })) };
    try {
      if (form.id) await api("PATCH", `/admin/calendars/${form.id}`, { body: { ...body, expectedVersion: form.version } });
      else await api("POST", "/admin/calendars", { body });
      setNote({ kind: "success", text: form.id ? "캘린더를 저장했습니다. 이미 붙은 기한은 그대로이고, 새로 계산하는 기한부터 적용합니다." : "캘린더를 만들었습니다. SLA 정책에서 고를 수 있습니다." });
      setForm(null);
      void list.reload();
    } catch (failure) {
      if (isConflict(failure)) {
        setForm(null);
        setNote({ kind: "warning", text: CONFLICT_TEXT });
        void list.reload();
      } else {
        const dup = failure instanceof ApiFailure && failure.fieldCode("name") === "DUPLICATE";
        setFormError(dup ? "같은 이름의 캘린더가 있습니다." : `${failureText(failure)}${fieldsLine(failure, CALENDAR_FIELDS) ? ` (${fieldsLine(failure, CALENDAR_FIELDS)})` : ""}`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <NoteBanner note={note} onClose={() => setNote(null)} />
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        SLA 기한은 영업시간만 셉니다. 캘린더의 시간대로 요일별 영업 구간과 휴일을 정하고, 영업 구간 밖과 휴일에는 시간이 흐르지 않습니다. 캘린더는 고객 SLA 정책에서 고릅니다.
      </p>
      <Toolbar>
        <Button size="md" onClick={() => open()}>
          캘린더 추가
        </Button>
      </Toolbar>
      {list.error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={list.error} /> : null}
      {list.items && list.items.length === 0 ? <Empty text="캘린더가 없습니다. 캘린더를 먼저 만들어야 SLA 정책을 만들 수 있습니다." /> : null}
      {list.items?.length ? (
        <Table size="md" aria-label="영업 캘린더">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>시간대</TableHeader>
              <TableHeader>영업시간</TableHeader>
              <TableHeader>휴일</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((calendar) => (
              <TableRow key={calendar.id}>
                <TableCell>{calendar.name}</TableCell>
                <TableCell>{calendar.timezone}</TableCell>
                <TableCell className="break-words">{hoursSummary(calendar.hours)}</TableCell>
                <TableCell>{calendar.holidays.length ? `${calendar.holidays.length}일` : "없음"}</TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" onClick={() => open(calendar)}>
                    편집
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={!!form}
        size="lg"
        modalHeading={form?.id ? "캘린더 편집" : "캘린더 추가"}
        primaryButtonText={busy ? "저장 중…" : "저장"}
        secondaryButtonText="취소"
        primaryButtonDisabled={!valid || busy}
        onRequestClose={() => setForm(null)}
        onRequestSubmit={() => void save()}
        preventCloseOnClickOutside
      >
        {form ? (
          <Stack gap={6}>
            {formError ? <InlineNotification kind="error" lowContrast hideCloseButton title={formError} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <TextInput id="cal-name" labelText="이름" maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <Select id="cal-timezone" labelText="시간대" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                {timeZones(form.timezone).map((zone) => (
                  <SelectItem key={zone} value={zone} text={zone} />
                ))}
              </Select>
            </div>
            <fieldset>
              <legend className="cds--label">요일별 영업 구간 (하루 최대 4개, 비우면 휴무)</legend>
              <div className="flex flex-col divide-y divide-(--cds-border-subtle-00) border-y border-(--cds-border-subtle-00)">
                {form.hours.map((day, n) => (
                  <div key={n} className="flex flex-wrap items-start gap-3 py-2">
                    <span className="w-8 pt-2 text-sm font-semibold">{DAYS[n]}</span>
                    <div className="flex flex-1 flex-col gap-2">
                      {day.length === 0 ? <span className="pt-2 text-sm text-(--cds-text-helper)">휴무</span> : null}
                      {day.map((interval, k) => (
                        <div key={k} className="flex items-center gap-2">
                          <TextInput
                            id={`cal-${n}-${k}-start`}
                            size="sm"
                            labelText={`${DAYS[n]}요일 구간 ${k + 1} 시작`}
                            hideLabel
                            className="w-24"
                            placeholder="09:00"
                            maxLength={5}
                            value={interval.start}
                            onChange={(e) => setDay(n, day.map((i, m) => (m === k ? { ...i, start: e.target.value } : i)))}
                          />
                          <span aria-hidden>–</span>
                          <TextInput
                            id={`cal-${n}-${k}-end`}
                            size="sm"
                            labelText={`${DAYS[n]}요일 구간 ${k + 1} 끝`}
                            hideLabel
                            className="w-24"
                            placeholder="18:00"
                            maxLength={5}
                            value={interval.end}
                            onChange={(e) => setDay(n, day.map((i, m) => (m === k ? { ...i, end: e.target.value } : i)))}
                          />
                          <Button kind="ghost" size="sm" onClick={() => setDay(n, day.filter((_, m) => m !== k))}>
                            빼기
                          </Button>
                        </div>
                      ))}
                      {problems[n] ? <span className="text-xs text-app-danger">{problems[n]}</span> : null}
                    </div>
                    <Button kind="ghost" size="sm" disabled={day.length >= 4} onClick={() => setDay(n, [...day, day.length ? { start: day[day.length - 1].end, end: "24:00" } : { start: "09:00", end: "18:00" }])}>
                      구간 추가
                    </Button>
                  </div>
                ))}
              </div>
              <Button className="mt-2" kind="ghost" size="sm" onClick={() => setForm({ ...form, hours: form.hours.map((d, n) => (n > 0 && n < 5 ? form.hours[0].map((i) => ({ ...i })) : d)) })}>
                월요일 구간을 화~금에 복사
              </Button>
            </fieldset>
            <fieldset>
              <legend className="cds--label">휴일 (저장하면 목록 전체를 바꿉니다)</legend>
              {form.holidays.length === 0 ? <p className="text-sm text-(--cds-text-helper)">휴일이 없습니다.</p> : null}
              <div className="flex flex-col gap-2">
                {form.holidays.map((holiday) => (
                  <div key={holiday.key} className="flex items-start gap-2">
                    <TextInput
                      id={`hol-date-${holiday.key}`}
                      type="date"
                      size="sm"
                      labelText="날짜"
                      hideLabel
                      className="w-44"
                      value={holiday.date}
                      invalid={holidayDup.has(holiday.date)}
                      invalidText="같은 날짜가 있습니다."
                      onChange={(e) => setForm({ ...form, holidays: form.holidays.map((h) => (h.key === holiday.key ? { ...h, date: e.target.value } : h)) })}
                    />
                    <TextInput
                      id={`hol-name-${holiday.key}`}
                      size="sm"
                      labelText="이름"
                      hideLabel
                      placeholder="휴일 이름 (예: 신정)"
                      maxLength={100}
                      value={holiday.name}
                      onChange={(e) => setForm({ ...form, holidays: form.holidays.map((h) => (h.key === holiday.key ? { ...h, name: e.target.value } : h)) })}
                    />
                    <Button kind="ghost" size="sm" onClick={() => setForm({ ...form, holidays: form.holidays.filter((h) => h.key !== holiday.key) })}>
                      빼기
                    </Button>
                  </div>
                ))}
              </div>
              <Button className="mt-2" kind="ghost" size="sm" disabled={form.holidays.length >= 400} onClick={() => setForm({ ...form, holidays: [...form.holidays, { key: newKeyOf(), date: "", name: "" }] })}>
                휴일 추가
              </Button>
              {holidayBad ? <p className="mt-1 text-xs text-app-danger">휴일마다 날짜와 이름을 모두 적으세요.</p> : null}
            </fieldset>
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}

// ── 고객 SLA 정책 (API 명세 18.1, 코드·상태 정의서 14.2) ─────────

type Pair = { response: number; resolution: number };
type Targets = Record<"p1" | "p2" | "p3" | "p4", Pair>;
type Policy = {
  id: string;
  name: string;
  customer: Named | null;
  calendar: Named;
  targets: Targets;
  warnPercent: number;
  pauseOnWaiting: boolean;
  escalationTeam: Named | null;
  escalationUser: Named | null;
  isActive: boolean;
  version: number;
};
type HM = { h: string; m: string };
type PolicyForm = {
  id?: string;
  version?: number;
  name: string;
  customerId: string;
  calendarId: string;
  targets: Record<keyof Targets, { response: HM; resolution: HM }>;
  warnPercent: number;
  pauseOnWaiting: boolean;
  escalationTeamId: string;
  escalationUserId: string;
  isActive: boolean;
};
type Team = Named & { isActive: boolean };
type StaffUser = Named & { role: string; status: string; isServiceAccount: boolean };

const LEVELS = ["p1", "p2", "p3", "p4"] as const;
/** 새 정책의 목표 기본값(업무분) **[가정]**. */
const DEFAULT_TARGETS: Targets = { p1: { response: 60, resolution: 240 }, p2: { response: 240, resolution: 1080 }, p3: { response: 480, resolution: 2700 }, p4: { response: 960, resolution: 5400 } };
const toHM = (minutes: number): HM => ({ h: String(Math.floor(minutes / 60)), m: String(minutes % 60) });
const ofHM = (value: HM) => (/^\d*$/.test(value.h) && /^\d*$/.test(value.m) && (value.h || value.m) ? Number(value.h || 0) * 60 + Number(value.m || 0) : NaN);
const POLICY_FIELDS: Record<string, string> = { name: "이름", customerId: "범위", calendarId: "캘린더", targets: "목표", warnPercent: "경고 시점", escalationTeamId: "에스컬레이션 팀", escalationUserId: "에스컬레이션 담당자" };

function targetProblem(pair: { response: HM; resolution: HM }) {
  const response = ofHM(pair.response);
  const resolution = ofHM(pair.resolution);
  if (!(response >= 1 && response <= 525_600) || !(resolution >= 1 && resolution <= 525_600)) return "1분 ~ 365일(525,600분) 사이로 적으세요.";
  if (response > resolution) return "첫 응답 목표가 해결 목표보다 길 수 없습니다.";
  return "";
}

const STAFF_ROLES = ["admin", "agent"] as const;

export function SlaPoliciesTab({ customers }: { customers: Named[] }) {
  const list = useArray<Policy>("/admin/sla-policies");
  const calendars = useArray<Calendar>("/admin/calendars");
  const teams = useList<Team>("/admin/teams");
  // 서버에서 역할·상태로 걸러 끝까지 읽는다(최근 100명만 읽으면 직원이 빠질 수 있다).
  const users = useUsersByRole<StaffUser>(STAFF_ROLES, true);
  const staff = users.items.filter((u) => !u.isServiceAccount);
  const [note, setNote] = useState<Note>(null);
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [formError, setFormError] = useState("");
  const [scopeError, setScopeError] = useState("");
  const [busy, setBusy] = useState(false);

  const open = (policy?: Policy) => {
    setFormError("");
    setScopeError("");
    const targets = (t: Targets) => Object.fromEntries(LEVELS.map((p) => [p, { response: toHM(t[p].response), resolution: toHM(t[p].resolution) }])) as PolicyForm["targets"];
    setForm(
      policy
        ? {
            id: policy.id,
            version: policy.version,
            name: policy.name,
            customerId: policy.customer?.id ?? "",
            calendarId: policy.calendar.id,
            targets: targets(policy.targets),
            warnPercent: policy.warnPercent,
            pauseOnWaiting: policy.pauseOnWaiting,
            escalationTeamId: policy.escalationTeam?.id ?? "",
            escalationUserId: policy.escalationUser?.id ?? "",
            isActive: policy.isActive,
          }
        : {
            name: "",
            customerId: "",
            calendarId: calendars.items?.[0]?.id ?? "",
            targets: targets(DEFAULT_TARGETS),
            warnPercent: 80,
            pauseOnWaiting: true,
            escalationTeamId: "",
            escalationUserId: "",
            isActive: true,
          },
    );
  };

  const problems = form ? Object.fromEntries(LEVELS.map((p) => [p, targetProblem(form.targets[p])])) : {};
  const warnBad = form ? !(form.warnPercent >= 50 && form.warnPercent <= 95) : false;
  const valid = !!form && !!form.name.trim() && !!form.calendarId && Object.values(problems).every((p) => !p) && !warnBad;

  async function save() {
    if (!form) return;
    setBusy(true);
    setFormError("");
    setScopeError("");
    const body = {
      name: form.name.trim(),
      customerId: form.customerId || null,
      calendarId: form.calendarId,
      targets: Object.fromEntries(LEVELS.map((p) => [p, { response: ofHM(form.targets[p].response), resolution: ofHM(form.targets[p].resolution) }])),
      warnPercent: form.warnPercent,
      pauseOnWaiting: form.pauseOnWaiting,
      escalationTeamId: form.escalationTeamId || null,
      escalationUserId: form.escalationUserId || null,
    };
    try {
      if (form.id) await api("PATCH", `/admin/sla-policies/${form.id}`, { body: { ...body, expectedVersion: form.version, isActive: form.isActive } });
      else await api("POST", "/admin/sla-policies", { body });
      setNote({ kind: "success", text: form.id ? "정책을 저장했습니다. 이미 접수된 티켓의 기한은 그대로이고, 새 접수부터 적용합니다." : "정책을 만들었습니다. 새 접수부터 기한을 붙입니다." });
      setForm(null);
      void list.reload();
    } catch (failure) {
      if (isConflict(failure)) {
        setForm(null);
        setNote({ kind: "warning", text: CONFLICT_TEXT });
        void list.reload();
      } else if (failure instanceof ApiFailure && failure.fieldCode("customerId") === "DUPLICATE") {
        setScopeError(form.customerId ? "이 고객사에는 이미 활성 정책이 있습니다. 기존 정책을 끄거나 고치세요." : "조직 기본 정책이 이미 있습니다. 기존 정책을 끄거나 고치세요.");
      } else {
        const fields = fieldsLine(failure, POLICY_FIELDS);
        setFormError(`${failureText(failure)}${fields ? ` (${fields})` : ""}`);
      }
    } finally {
      setBusy(false);
    }
  }

  const hm = (id: string, label: string, value: HM, set: (value: HM) => void, invalid: boolean) => (
    <div className="flex items-center gap-1">
      <div className="w-20">
        <TextInput id={`${id}-h`} size="sm" labelText={`${label} 시간`} hideLabel inputMode="numeric" value={value.h} invalid={invalid} onChange={(e) => set({ ...value, h: e.target.value.replace(/\D/g, "") })} />
      </div>
      <span className="text-xs text-(--cds-text-secondary)">시간</span>
      <div className="w-16">
        <TextInput id={`${id}-m`} size="sm" labelText={`${label} 분`} hideLabel inputMode="numeric" value={value.m} invalid={invalid} onChange={(e) => set({ ...value, m: e.target.value.replace(/\D/g, "") })} />
      </div>
      <span className="text-xs text-(--cds-text-secondary)">분</span>
    </div>
  );
  // 비활성·삭제된 항목이 이미 걸려 있으면 선택지에 남긴다.
  const keep = <T extends Named>(items: T[], current: string, name?: string) => (current && !items.some((i) => i.id === current) ? [...items, { id: current, name: `${name ?? "선택한 항목"} (비활성)` } as T] : items);
  const editing = form?.id ? list.items?.find((p) => p.id === form.id) : undefined;

  return (
    <>
      <NoteBanner note={note} onClose={() => setNote(null)} />
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        접수 때 티켓 고객사의 활성 정책을, 없으면 조직 기본 정책을 붙입니다. 우선순위별 첫 응답·해결 목표는 영업시간 기준입니다. 경고 시점이 지나면 담당자와 에스컬레이션 대상에게 알리고, 기한을
        넘기면 한 번 더 알립니다. 정책을 바꿔도 이미 붙은 기한은 바꾸지 않습니다.
      </p>
      {calendars.items && calendars.items.length === 0 ? <InlineNotification className="mb-4" kind="info" lowContrast hideCloseButton title="영업 캘린더가 없습니다." subtitle="영업 캘린더 탭에서 캘린더를 먼저 만드세요." /> : null}
      <Toolbar>
        <Button size="md" disabled={!calendars.items?.length} onClick={() => open()}>
          정책 추가
        </Button>
      </Toolbar>
      {list.error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={list.error} /> : null}
      {list.items && list.items.length === 0 ? <Empty text="SLA 정책이 없습니다. 정책이 없으면 티켓에 기한을 붙이지 않습니다." /> : null}
      {list.items?.length ? (
        <Table size="md" aria-label="고객 SLA 정책">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>범위</TableHeader>
              <TableHeader>캘린더</TableHeader>
              {LEVELS.map((p) => (
                <TableHeader key={p}>{PRIORITY_NAMES[p]}</TableHeader>
              ))}
              <TableHeader>경고</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((policy) => (
              <TableRow key={policy.id}>
                <TableCell>{policy.name}</TableCell>
                <TableCell>{policy.customer?.name ?? <span className="font-semibold">조직 기본</span>}</TableCell>
                <TableCell>{policy.calendar.name}</TableCell>
                {LEVELS.map((p) => (
                  <TableCell key={p} className="whitespace-nowrap text-xs">
                    응답 {minutesText(policy.targets[p].response)}
                    <span className="block">해결 {minutesText(policy.targets[p].resolution)}</span>
                  </TableCell>
                ))}
                <TableCell className="whitespace-nowrap text-xs">
                  {policy.warnPercent}%{policy.pauseOnWaiting ? <span className="block text-(--cds-text-helper)">답변 대기 때 멈춤</span> : null}
                </TableCell>
                <TableCell>
                  <Tag size="sm" type={policy.isActive ? "green" : "gray"}>
                    {policy.isActive ? "사용 중" : "꺼짐"}
                  </Tag>
                </TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" onClick={() => open(policy)}>
                    편집
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={!!form}
        size="lg"
        modalHeading={form?.id ? "SLA 정책 편집" : "SLA 정책 추가"}
        primaryButtonText={busy ? "저장 중…" : "저장"}
        secondaryButtonText="취소"
        primaryButtonDisabled={!valid || busy}
        onRequestClose={() => setForm(null)}
        onRequestSubmit={() => void save()}
        preventCloseOnClickOutside
      >
        {form ? (
          <Stack gap={6}>
            {formError ? <InlineNotification kind="error" lowContrast hideCloseButton title={formError} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <TextInput id="pol-name" labelText="이름" maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <Select
                id="pol-customer"
                labelText="범위"
                helperText="고객사마다 활성 정책은 하나, 조직 기본도 하나입니다."
                value={form.customerId}
                invalid={!!scopeError}
                invalidText={scopeError}
                onChange={(e) => {
                  setScopeError("");
                  setForm({ ...form, customerId: e.target.value });
                }}
              >
                <SelectItem value="" text="조직 기본 (고객사 없음·정책 없는 고객사)" />
                {keep(customers, form.customerId, editing?.customer?.name).map((c) => (
                  <SelectItem key={c.id} value={c.id} text={c.name} />
                ))}
              </Select>
              <Select id="pol-calendar" labelText="영업 캘린더" value={form.calendarId} onChange={(e) => setForm({ ...form, calendarId: e.target.value })}>
                {(calendars.items ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id} text={`${c.name} · ${c.timezone}`} />
                ))}
              </Select>
              <NumberInput
                id="pol-warn"
                label="경고 시점 (목표의 %)"
                helperText="목표 시간의 이 비율이 지나면 임박으로 보고 알립니다. 50 ~ 95."
                min={50}
                max={95}
                step={5}
                value={form.warnPercent}
                invalid={warnBad}
                invalidText="50에서 95 사이로 적으세요."
                onChange={(_e, { value }) => setForm({ ...form, warnPercent: Number(value) })}
              />
            </div>
            <fieldset>
              <legend className="cds--label">우선순위별 목표 (영업시간 기준)</legend>
              <div className="border-y border-(--cds-border-subtle-00)">
                <div className="grid grid-cols-[6rem_1fr_1fr] gap-3 border-b border-(--cds-border-subtle-00) py-2 text-xs text-(--cds-text-secondary)">
                  <span>우선순위</span>
                  <span>첫 응답</span>
                  <span>해결</span>
                </div>
                {LEVELS.map((p) => (
                  <div key={p} className="grid grid-cols-[6rem_1fr_1fr] items-center gap-3 border-b border-(--cds-border-subtle-00) py-2 last:border-b-0">
                    <span className="text-sm font-semibold">{PRIORITY_NAMES[p]}</span>
                    {hm(`pol-${p}-response`, `${PRIORITY_NAMES[p]} 첫 응답`, form.targets[p].response, (value) => setForm({ ...form, targets: { ...form.targets, [p]: { ...form.targets[p], response: value } } }), !!problems[p])}
                    {hm(`pol-${p}-resolution`, `${PRIORITY_NAMES[p]} 해결`, form.targets[p].resolution, (value) => setForm({ ...form, targets: { ...form.targets, [p]: { ...form.targets[p], resolution: value } } }), !!problems[p])}
                    {problems[p] ? <span className="col-span-3 text-xs text-app-danger">{problems[p]}</span> : null}
                  </div>
                ))}
              </div>
            </fieldset>
            <Toggle
              id="pol-pause"
              labelText="답변 대기 중 기한"
              labelA="계속 흐름"
              labelB="멈춤"
              toggled={form.pauseOnWaiting}
              onToggle={(checked) => setForm({ ...form, pauseOnWaiting: checked })}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Select id="pol-team" labelText="에스컬레이션 팀 (선택)" helperText="임박·초과 때 이 팀 구성원에게도 알립니다." value={form.escalationTeamId} onChange={(e) => setForm({ ...form, escalationTeamId: e.target.value })}>
                <SelectItem value="" text="없음" />
                {keep(teams.items.filter((t) => t.isActive), form.escalationTeamId, editing?.escalationTeam?.name).map((t) => (
                  <SelectItem key={t.id} value={t.id} text={t.name} />
                ))}
              </Select>
              <Select id="pol-user" labelText="에스컬레이션 담당자 (선택)" helperText="관리자·담당자 중 한 사람." value={form.escalationUserId} onChange={(e) => setForm({ ...form, escalationUserId: e.target.value })}>
                <SelectItem value="" text="없음" />
                {keep(staff, form.escalationUserId, editing?.escalationUser?.name).map((u) => (
                  <SelectItem key={u.id} value={u.id} text={u.name} />
                ))}
              </Select>
            </div>
            {form.id ? (
              <Toggle
                id="pol-active"
                labelText="사용"
                labelA="꺼짐 (새 접수에 붙이지 않음)"
                labelB="사용 중"
                toggled={form.isActive}
                onToggle={(checked) => {
                  setScopeError("");
                  setForm({ ...form, isActive: checked });
                }}
              />
            ) : null}
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}
