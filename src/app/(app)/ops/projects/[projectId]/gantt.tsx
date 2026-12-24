"use client";

import { Button, InlineLoading, InlineNotification, Stack, Tag, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState } from "react";
import type { ProjectMilestone } from "@/lib/project-workspace";
import { api, ApiFailure, CONFLICT_TEXT, failureText, isConflict, TASK_STATUS_NAMES, today } from "@/lib/api";

// ── 응답 모양(API 명세 18.4) ────────────────────────────────────

type ScheduledTask = {
  id: string;
  title: string;
  status: string;
  progress: number;
  startDate: string | null;
  dueDate: string | null;
  version: number;
  assignee: { id: string; name: string } | null;
  cycle: { id: string; number: number } | null;
  predecessor: { id: string; title: string; status: string } | null;
};
type Schedule = { from: string; to: string; tasks: ScheduledTask[]; unscheduled: { id: string; title: string; status: string; progress: number }[] };
type TaskRef = { id: string; title: string };

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
const dateOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => dateOf(dayNumber(date) + days);
const STATUS_COLORS: Record<string, { track: string; fill: string }> = {
  todo: { track: "bg-app-track-neutral", fill: "bg-app-chart-neutral" },
  in_progress: { track: "bg-app-track-info", fill: "bg-app-chart-info" },
  done: { track: "bg-app-track-success", fill: "bg-app-chart-success" },
};
const STATUS_TAG: Record<string, "gray" | "blue" | "green"> = { todo: "gray", in_progress: "blue", done: "green" };

/** 기간 길이에 맞춰 하루 칸 너비를 고른다. 길면 가로로 스크롤한다. */
const dayWidthOf = (days: number) => (days <= 45 ? 28 : days <= 120 ? 14 : 6);

/** SCR-25 간트. 작업의 시작일·마감일로 막대를, 진척률로 채움을 그린다. 막대를 누르면 일정을 고친다. */
export function Gantt({ projectId, canWrite, milestones, onChanged }: { projectId: string; canWrite: boolean; milestones: ProjectMilestone[]; onChanged(): void }) {
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [data, setData] = useState<Schedule | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [edit, setEdit] = useState<TaskRef | null>(null);
  const [note, setNote] = useState<{ kind: "success" | "warning"; text: string } | null>(null);

  // 기간이 바뀌거나 일정을 고친 뒤(tick) 다시 읽는다. 처음에는 서버 기본 기간(오늘 앞뒤 30일).
  useEffect(() => {
    let live = true;
    const params = range ? `?from=${range.from}&to=${range.to}` : "";
    api<Schedule>("GET", `/projects/${projectId}/schedule${params}`)
      .then(
        (next) => {
          if (!live) return;
          setData(next);
          setDraft({ from: next.from, to: next.to });
          setError("");
        },
        (failure) => live && setError(failure instanceof ApiFailure && failure.fieldCode("to") === "NOT_ALLOWED" ? "기간이 거꾸로이거나 366일을 넘습니다." : failureText(failure)),
      )
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [projectId, range, tick]);
  const load = () => {
    setLoading(true);
    setTick((n) => n + 1);
  };
  const changeRange = (next: { from: string; to: string }) => {
    setLoading(true);
    setRange(next);
  };

  const span = draft.from && draft.to ? dayNumber(draft.to) - dayNumber(draft.from) : NaN;
  const rangeProblem = !draft.from || !draft.to ? "시작일과 끝일을 모두 고르세요." : span < 0 ? "끝일이 시작일보다 앞섭니다." : span > MAX_DAYS ? `최대 ${MAX_DAYS}일까지 볼 수 있습니다.` : "";
  const preset = (from: string, to: string) => changeRange({ from, to });
  const now = today();
  const monthStart = `${now.slice(0, 8)}01`;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextInput id="gantt-from" type="date" size="md" labelText="시작일" className="w-44" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <TextInput id="gantt-to" type="date" size="md" labelText="끝일" className="w-44" value={draft.to} invalid={!!rangeProblem && !!draft.from && !!draft.to} invalidText={rangeProblem} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Button size="md" kind="tertiary" disabled={!!rangeProblem} onClick={() => changeRange({ ...draft })}>
          보기
        </Button>
        <div className="flex gap-1">
          <Button size="md" kind="ghost" onClick={() => preset(monthStart, addDays(addDays(monthStart, 32).slice(0, 8) + "01", -1))}>
            이번 달
          </Button>
          <Button size="md" kind="ghost" onClick={() => preset(addDays(now, -30), addDays(now, 30))}>
            앞뒤 30일
          </Button>
          <Button size="md" kind="ghost" onClick={() => preset(addDays(now, -7), addDays(now, 90))}>
            앞으로 3개월
          </Button>
        </div>
        {loading ? <InlineLoading className="w-auto" description="읽는 중" /> : null}
      </div>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      {note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null}
      {data ? <Chart data={data} canWrite={canWrite} milestones={milestones.filter((item) => item.date >= data.from && item.date <= data.to)} onOpen={setEdit} /> : null}
      {data ? (
        <section className="mt-8">
          <h3 className="mb-1 text-base font-semibold">
            일정 미지정 <span className="font-normal text-(--cds-text-secondary)">{data.unscheduled.length}건</span>
          </h3>
          <p className="mb-2 text-sm text-(--cds-text-secondary)">시작일과 마감일이 모두 없는 작업입니다. {canWrite ? "눌러서 일정을 정하면 간트에 나타납니다." : ""}</p>
          {data.unscheduled.length === 0 ? (
            <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">일정이 없는 작업이 없습니다.</p>
          ) : (
            <ul className="grid gap-2 md:grid-cols-2">
              {data.unscheduled.map((task) => (
                <li key={task.id}>
                  <button type="button" className="flex w-full items-center gap-2 bg-app-surface-muted p-3 text-left text-sm hover:bg-app-surface-pressed" onClick={() => setEdit(task)}>
                    <span className="flex-1 break-words">{task.title}</span>
                    <Tag size="sm" type={STATUS_TAG[task.status] ?? "gray"}>
                      {TASK_STATUS_NAMES[task.status] ?? task.status}
                    </Tag>
                    <span className="tabular-nums text-xs text-(--cds-text-secondary)">{task.progress}%</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {edit ? (
        <ScheduleModal
          task={edit}
          canWrite={canWrite}
          onClose={() => setEdit(null)}
          onSaved={(text, kind = "success") => {
            setNote({ kind, text });
            load();
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function Chart({ data, canWrite, milestones, onOpen }: { data: Schedule; canWrite: boolean; milestones: ProjectMilestone[]; onOpen(task: TaskRef): void }) {
  const first = dayNumber(data.from);
  const days = dayNumber(data.to) - first + 1;
  const w = dayWidthOf(days);
  const width = days * w;
  const todayIndex = dayNumber(today()) - first;
  const list = Array.from({ length: days }, (_, n) => new Date((first + n) * DAY_MS));
  // 달 머리글: 같은 달이 이어지는 칸을 묶는다.
  const months: { label: string; start: number; length: number }[] = [];
  list.forEach((d, n) => {
    const label = `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월`;
    const last = months[months.length - 1];
    if (last && last.label === label) last.length++;
    else months.push({ label, start: n, length: 1 });
  });
  const weekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
  const LEFT = 224;

  if (!data.tasks.length && !milestones.length) {
    return <p className="bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">이 기간에 걸친 작업이 없습니다. 기간을 넓히거나 아래 일정 미지정 작업에 날짜를 정하세요.</p>;
  }

  return (
    <div className="overflow-x-auto border border-(--cds-border-subtle-00)" role="region" aria-label="간트 차트" tabIndex={0}>
      <div style={{ width: LEFT + width }} className="relative">
        {/* 머리글 */}
        <div className="sticky top-0 z-20 flex border-b border-app-border bg-app-surface">
          <div className="sticky left-0 z-30 flex shrink-0 items-end border-r border-app-border bg-app-surface px-3 pb-1 text-xs font-semibold text-(--cds-text-secondary)" style={{ width: LEFT }}>
            작업
          </div>
          <div style={{ width }}>
            <div className="flex h-6 border-b border-(--cds-border-subtle-00)">
              {months.map((m) => (
                <div key={m.label} className="overflow-hidden whitespace-nowrap border-r border-(--cds-border-subtle-00) px-1 text-xs font-semibold leading-6" style={{ width: m.length * w }}>
                  {m.length * w >= 56 ? m.label : ""}
                </div>
              ))}
            </div>
            <div className="flex h-6">
              {list.map((d, n) => (
                <div
                  key={n}
                  className={`shrink-0 border-r border-app-surface-muted text-center text-[10px] leading-6 tabular-nums ${weekend(d) ? "bg-app-surface-muted text-(--cds-text-helper)" : "text-(--cds-text-secondary)"} ${n === todayIndex ? "font-bold text-(--cds-link-primary)" : ""}`}
                  style={{ width: w }}
                >
                  {/* 칸이 좁으면 매월 1일과 월요일만 적는다. */ w >= 20 || d.getUTCDate() === 1 || d.getUTCDay() === 1 ? d.getUTCDate() : ""}
                </div>
              ))}
            </div>
          </div>
        </div>
        {/* 행 */}
        <ul>
          {milestones.map((item) => <li key={item.label} className="flex border-b border-app-border">
            <div className="sticky left-0 z-10 shrink-0 border-r border-app-border bg-app-surface px-3 py-2 text-xs" style={{ width: LEFT }}>
              <span className="font-semibold">{item.label}</span> · <time dateTime={item.date}>{item.date}</time>
            </div>
            <div className="relative" style={{ width }}><span aria-hidden className="absolute top-3 h-2.5 w-2.5 rotate-45 bg-app-chart-info" style={{ left: (dayNumber(item.date) - first + 0.5) * w - 5 }} /></div>
          </li>)}
          {data.tasks.map((task) => {
            const start = dayNumber(task.startDate ?? task.dueDate!) - first;
            const end = dayNumber(task.dueDate ?? task.startDate!) - first;
            const left = Math.max(0, start);
            const right = Math.min(days - 1, end);
            const colors = STATUS_COLORS[task.status] ?? STATUS_COLORS.todo;
            const progress = task.status === "done" ? 100 : task.progress;
            const label = `${task.title}, ${task.startDate ?? "시작일 없음"} ~ ${task.dueDate ?? "마감일 없음"}, ${TASK_STATUS_NAMES[task.status] ?? task.status}, 진척률 ${progress}%`;
            return (
              <li key={task.id} className="flex border-b border-(--cds-border-subtle-00) hover:bg-app-surface-hover">
                <div className="sticky left-0 z-10 shrink-0 border-r border-app-border bg-app-surface px-3 py-2" style={{ width: LEFT }}>
                  <button type="button" className="cds--link block w-full truncate text-left text-sm" title={task.title} onClick={() => onOpen(task)}>
                    {task.title}
                  </button>
                  <span className="block truncate text-xs text-(--cds-text-helper)">
                    {task.assignee?.name ?? "담당자 없음"}
                    {task.cycle ? ` · 주기 ${task.cycle.number}` : " · 백로그"}
                  </span>
                  {task.predecessor ? <span className="block truncate text-xs" title={task.predecessor.title}>
                    {task.predecessor.status === "done" ? "선행 완료" : "선행 대기"} · {task.predecessor.title}
                  </span> : null}
                </div>
                <div className="relative min-h-14" style={{ width }}>
                  {/* 주말 바탕과 오늘 선 */}
                  {w >= 6
                    ? list.map((d, n) => (weekend(d) ? <div key={n} aria-hidden className="absolute inset-y-0 bg-app-surface-muted" style={{ left: n * w, width: w }} /> : null))
                    : null}
                  {todayIndex >= 0 && todayIndex < days ? <div aria-hidden className="absolute inset-y-0 z-[1] w-px bg-app-chart-info" style={{ left: todayIndex * w + w / 2 }} /> : null}
                  <button
                    type="button"
                    aria-label={canWrite ? `${label}. 일정 고치기` : label}
                    title={label}
                    onClick={() => onOpen(task)}
                    className={`absolute top-4 z-[2] h-6 overflow-hidden ${colors.track} outline-offset-2 hover:ring-2 hover:ring-(--cds-focus) focus:ring-2 focus:ring-(--cds-focus) ${start < 0 ? "" : "rounded-l-sm"} ${end >= days ? "" : "rounded-r-sm"}`}
                    style={{ left: left * w + 1, width: Math.max(w - 2, (right - left + 1) * w - 2) }}
                  >
                    <span className={`absolute inset-y-0 left-0 ${colors.fill}`} style={{ width: `${progress}%` }} />
                    <span className={`relative z-[1] block truncate px-1 text-left text-xs leading-6 ${progress >= 50 ? "text-white" : "text-(--cds-text-primary)"}`}>
                      {(right - left + 1) * w >= 40 ? `${progress}%` : ""}
                    </span>
                  </button>
                  {start < 0 ? <span aria-hidden className="absolute left-0 top-4 z-[3] text-xs leading-6 text-(--cds-text-secondary)">◀</span> : null}
                  {end >= days ? <span aria-hidden className="absolute right-0 top-4 z-[3] text-xs leading-6 text-(--cds-text-secondary)">▶</span> : null}
                  {!task.startDate || !task.dueDate ? (
                    <span className="absolute top-10 z-[2] whitespace-nowrap text-[10px] text-(--cds-text-helper)" style={{ left: left * w }}>
                      {task.startDate ? "마감일 없음" : "시작일 없음"}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex flex-wrap gap-4 border-t border-(--cds-border-subtle-00) px-3 py-2 text-xs text-(--cds-text-secondary)">
        {Object.entries(STATUS_COLORS).map(([status, c]) => (
          <span key={status} className="flex items-center gap-1">
            <span className={`inline-block h-3 w-6 ${c.track}`}>
              <span className={`block h-3 w-3 ${c.fill}`} />
            </span>
            {TASK_STATUS_NAMES[status]}
          </span>
        ))}
        <span>막대의 진한 부분이 진척률입니다. ◀ ▶ 는 기간 밖으로 이어집니다.</span>
      </div>
    </div>
  );
}

type TaskFull = { id: string; title: string; status: string; progress: number; startDate: string | null; dueDate: string | null; version: number };

/** 일정 고치기(작업 PATCH, API 명세 M2). 날짜를 모두 지우면 일정 미지정으로 돌아간다. */
function ScheduleModal({ task, canWrite, onClose, onSaved }: { task: TaskRef; canWrite: boolean; onClose(): void; onSaved(text: string, kind?: "success" | "warning"): void }) {
  const [current, setCurrent] = useState<TaskFull | null>(null);
  const [form, setForm] = useState({ startDate: "", dueDate: "", progress: "" });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const fetchTask = useCallback(
    () =>
      api<TaskFull>("GET", `/tasks/${task.id}`).then(
        (fresh) => {
          setCurrent(fresh);
          setForm({ startDate: fresh.startDate ?? "", dueDate: fresh.dueDate ?? "", progress: String(fresh.progress) });
        },
        (failure) => setError(failureText(failure)),
      ),
    [task.id],
  );
  useEffect(() => {
    void fetchTask();
  }, [fetchTask]);

  const done = current?.status === "done";

  async function save() {
    if (!current) return;
    setBusy(true);
    setError("");
    setFieldErrors({});
    const body: Record<string, unknown> = { expectedVersion: current.version };
    if ((form.startDate || null) !== current.startDate) body.startDate = form.startDate || null;
    if ((form.dueDate || null) !== current.dueDate) body.dueDate = form.dueDate || null;
    if (!done && form.progress !== String(current.progress)) body.progress = form.progress === "" ? null : Number(form.progress);
    if (Object.keys(body).length === 1) {
      setBusy(false);
      onClose();
      return;
    }
    try {
      await api("PATCH", `/tasks/${current.id}`, { body });
      const cleared = !form.startDate && !form.dueDate;
      onSaved(cleared ? `"${current.title}"의 일정을 지웠습니다. 일정 미지정으로 옮겼습니다.` : `"${current.title}"의 일정을 저장했습니다.`);
      onClose();
    } catch (failure) {
      if (isConflict(failure)) {
        await fetchTask();
        setError(CONFLICT_TEXT);
      } else if (failure instanceof ApiFailure && failure.fields.length) {
        const next: Record<string, string> = {};
        for (const f of failure.fields) {
          if (f.field === "dueDate" || f.field === "startDate") next.dueDate = "마감일이 시작일보다 앞설 수 없습니다.";
          else if (f.field === "progress") next.progress = "진척률은 0에서 100 사이의 정수로 적으세요.";
          else next[f.field] = "값을 확인해 주세요.";
        }
        setFieldErrors(next);
        setError(failureText(failure));
      } else setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      modalHeading={task.title}
      modalLabel="작업 일정"
      primaryButtonText={canWrite ? (busy ? "저장 중…" : "저장") : "닫기"}
      secondaryButtonText={canWrite ? "취소" : undefined}
      primaryButtonDisabled={canWrite && (busy || !current)}
      onRequestClose={onClose}
      onRequestSubmit={() => (canWrite ? void save() : onClose())}
    >
      {!current && !error ? <InlineLoading description="읽는 중" /> : null}
      {current ? (
        <Stack gap={5}>
          {error ? <InlineNotification kind={isConflictText(error) ? "warning" : "error"} lowContrast hideCloseButton title={error} role="alert" /> : null}
          <div>
            <Tag size="sm" type={STATUS_TAG[current.status] ?? "gray"}>
              {TASK_STATUS_NAMES[current.status] ?? current.status}
            </Tag>
          </div>
          <TextInput id="sched-start" type="date" labelText="시작일" readOnly={!canWrite} value={form.startDate} invalid={!!fieldErrors.startDate} invalidText={fieldErrors.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
          <TextInput id="sched-due" type="date" labelText="마감일" readOnly={!canWrite} value={form.dueDate} invalid={!!fieldErrors.dueDate} invalidText={fieldErrors.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
          <TextInput
            id="sched-progress"
            labelText="진척률 (%)"
            inputMode="numeric"
            helperText={done ? "완료한 작업은 100%입니다." : "0 ~ 100"}
            readOnly={!canWrite}
            disabled={done}
            value={done ? "100" : form.progress}
            invalid={!!fieldErrors.progress}
            invalidText={fieldErrors.progress}
            onChange={(e) => setForm({ ...form, progress: e.target.value.replace(/[^\d-]/g, "") })}
          />
          {canWrite && (form.startDate || form.dueDate) ? (
            <Button kind="ghost" size="sm" onClick={() => setForm({ ...form, startDate: "", dueDate: "" })}>
              날짜 지우기 (일정 미지정으로)
            </Button>
          ) : null}
        </Stack>
      ) : error ? (
        <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
      ) : null}
    </Modal>
  );
}

const isConflictText = (text: string) => text === CONFLICT_TEXT;
