"use client";

import {
  Button, InlineNotification, Modal, Select, SelectItem, SkeletonText, Stack, Tab, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TabList, TabPanel, TabPanels, Tabs, Tag,
  TextArea, TextInput,
} from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  api, ApiFailure, CHANNEL_NAMES, CONFLICT_TEXT, dateTime, failureText, isConflict, PROBLEM_STATUS_NAMES, PROBLEM_STATUS_TAGS, STATUS_NAMES, STATUS_TAGS, TASK_STATUS_NAMES,
} from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

type Detail = {
  id: string;
  number: string;
  title: string;
  service: string;
  status: string;
  owner: { id: string; name: string } | null;
  ticketCount: number;
  taskCount: number;
  updatedAt: string;
  symptom: string;
  cause: string | null;
  version: number;
  resolvedAt: string | null;
  createdBy: { name: string };
  createdAt: string;
  tickets: { id: string; number: string; title: string; status: string; channel: string; linkedAt: string }[];
  hiddenTickets: number;
  tasks: { id: string; projectId: string; title: string; status: string; assignee: { name: string } | null; dueDate: string | null; linkedAt: string }[];
  hiddenTasks: number;
};
type Note = { kind: "success" | "error" | "warning"; text: string };
type TicketHit = { id: string; number: string; title: string; status: string };
type TaskHit = { id: string; title: string; status: string; assignee: { name: string } | null; dueDate: string | null };

/** SCR-42 문제 상세: 원인 분석, 연결 티켓, 재발 방지 작업. */
export function Problem({ problemId }: { problemId: string }) {
  const [problem, setProblem] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState(0);

  const reload = useCallback(() => api<Detail>("GET", `/problems/${problemId}`).then(setProblem, setLoadError), [problemId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  /** 바꾸는 요청은 문제 상세를 돌려준다. 충돌이면 최신을 읽고 알린다. */
  const run = async (action: () => Promise<Detail>, done: string, failureOf?: (failure: unknown) => string | null) => {
    setNote(null);
    try {
      setProblem(await action());
      setNote({ kind: "success", text: done });
      return true;
    } catch (failure) {
      if (isConflict(failure)) {
        await reload();
        setNote({ kind: "warning", text: CONFLICT_TEXT });
      } else setNote({ kind: "error", text: failureOf?.(failure) ?? failureText(failure) });
      return false;
    }
  };

  if (loadError) {
    const missing = loadError instanceof ApiFailure && loadError.status === 404;
    return (
      <div>
        <InlineNotification kind={missing ? "info" : "error"} lowContrast hideCloseButton title={missing ? "문제를 찾을 수 없습니다." : failureText(loadError)} />
        <Link className="cds--link mt-4 inline-block" href="/ops/problems">
          문제 목록으로
        </Link>
      </div>
    );
  }
  if (!problem) return <SkeletonText paragraph lineCount={8} />;

  return (
    <article>
      <Link className="cds--link text-sm" href="/ops/problems">
        ← 문제 목록으로
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-(--cds-text-secondary)">{problem.number}</span>
            <Tag size="sm" type={PROBLEM_STATUS_TAGS[problem.status] ?? "gray"}>
              {PROBLEM_STATUS_NAMES[problem.status] ?? problem.status}
            </Tag>
          </div>
          <h1 className="mt-1 break-words text-2xl font-semibold">{problem.title}</h1>
          <p className="mt-1 text-sm text-(--cds-text-secondary)">
            {problem.service} · 담당 {problem.owner?.name ?? "없음"} · 등록 {problem.createdBy.name} {dateTime(problem.createdAt)}
            {problem.resolvedAt ? ` · 해결 ${dateTime(problem.resolvedAt)}` : ""}
          </p>
        </div>
        <Button kind="tertiary" size="md" onClick={() => setEditing(true)}>
          문제 편집
        </Button>
      </div>
      {note ? <InlineNotification className="mt-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}

      <Tabs selectedIndex={tab} onChange={({ selectedIndex }) => setTab(selectedIndex)}>
        <TabList aria-label="문제 상세" className="mt-6">
          <Tab>원인 분석</Tab>
          <Tab>연결 티켓 {problem.ticketCount}</Tab>
          <Tab>재발 방지 작업 {problem.taskCount}</Tab>
        </TabList>
        <TabPanels>
          <TabPanel>{tab === 0 ? <Analysis problem={problem} onEdit={() => setEditing(true)} /> : null}</TabPanel>
          <TabPanel>{tab === 1 ? <LinkedTickets problem={problem} run={run} /> : null}</TabPanel>
          <TabPanel>{tab === 2 ? <LinkedTasks problem={problem} run={run} /> : null}</TabPanel>
        </TabPanels>
      </Tabs>

      {editing ? <EditProblem problem={problem} onClose={() => setEditing(false)} run={run} /> : null}
    </article>
  );
}

type Run = (action: () => Promise<Detail>, done: string, failureOf?: (failure: unknown) => string | null) => Promise<boolean>;

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border border-(--cds-border-subtle-00) p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Analysis({ problem, onEdit }: { problem: Detail; onEdit(): void }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="관찰된 증상">
        <p className="whitespace-pre-wrap break-words text-sm">{problem.symptom}</p>
      </Box>
      <Box title="원인과 대응">
        {problem.cause ? (
          <p className="whitespace-pre-wrap break-words text-sm">{problem.cause}</p>
        ) : (
          <div className="text-sm text-(--cds-text-secondary)">
            <p>아직 원인과 대응을 기록하지 않았습니다. 원인 확인·해결로 바꾸려면 원인을 먼저 적어야 합니다.</p>
            <Button className="mt-2" kind="ghost" size="sm" onClick={onEdit}>
              원인 적기
            </Button>
          </div>
        )}
      </Box>
    </div>
  );
}

// ── 편집 ─────────────────────────────────────────────────────────

function EditProblem({ problem, onClose, run }: { problem: Detail; onClose(): void; run: Run }) {
  const { staff } = useTicketOptions();
  const [form, setForm] = useState({
    title: problem.title,
    service: problem.service,
    symptom: problem.symptom,
    cause: problem.cause ?? "",
    status: problem.status,
    ownerId: problem.owner?.id ?? "",
  });
  const [causeError, setCauseError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const needsCause = (form.status === "known_error" || form.status === "resolved") && !form.cause.trim();
  const people = problem.owner && !staff.people.some((p) => p.id === problem.owner!.id) ? [...staff.people, { ...problem.owner, role: "" }] : staff.people;
  return (
    <Modal
      open
      size="md"
      modalHeading={`${problem.number} 편집`}
      primaryButtonText={busy ? "저장하는 중…" : "저장"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !form.title.trim() || !form.service.trim() || !form.symptom.trim() || needsCause}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        const body: Record<string, unknown> = { expectedVersion: problem.version };
        if (form.title.trim() !== problem.title) body.title = form.title.trim();
        if (form.service.trim() !== problem.service) body.service = form.service.trim();
        if (form.symptom.trim() !== problem.symptom) body.symptom = form.symptom.trim();
        if ((form.cause.trim() || null) !== (problem.cause ?? null)) body.cause = form.cause.trim() || null;
        if (form.status !== problem.status) body.status = form.status;
        if ((form.ownerId || null) !== (problem.owner?.id ?? null)) body.ownerId = form.ownerId || null;
        setBusy(true);
        setCauseError("");
        const ok = await run(
          () => api<Detail>("PATCH", `/problems/${problem.id}`, { body }),
          "문제를 저장했습니다.",
          (failure) => {
            if (failure instanceof ApiFailure && failure.fieldCode("cause") === "REQUIRED") {
              setCauseError("원인 확인·해결로 바꾸려면 원인을 적어 주세요.");
              return "원인 확인·해결로 바꾸려면 원인을 적어 주세요.";
            }
            if (failure instanceof ApiFailure && failure.fieldCode("ownerId")) return "고를 수 없는 담당자입니다. 활성 관리자·담당자만 고를 수 있습니다.";
            return null;
          },
        );
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <Stack gap={5}>
        <TextInput id="problem-title" labelText="제목" maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} />
        <div className="grid gap-4 md:grid-cols-3">
          <TextInput id="problem-service-edit" labelText="서비스" maxLength={100} value={form.service} onChange={(e) => set({ service: e.target.value })} />
          <Select id="problem-status-edit" labelText="상태" value={form.status} onChange={(e) => set({ status: e.target.value })}>
            {Object.entries(PROBLEM_STATUS_NAMES).map(([value, text]) => (
              <SelectItem key={value} value={value} text={text} />
            ))}
          </Select>
          <Select id="problem-owner-edit" labelText="담당자" value={form.ownerId} onChange={(e) => set({ ownerId: e.target.value })}>
            <SelectItem value="" text="담당자 없음" />
            {people.map((person) => (
              <SelectItem key={person.id} value={person.id} text={person.name} />
            ))}
          </Select>
        </div>
        <TextArea id="problem-symptom-edit" labelText="관찰된 증상" rows={4} maxCount={10000} enableCounter value={form.symptom} onChange={(e) => set({ symptom: e.target.value })} />
        <TextArea
          id="problem-cause-edit"
          labelText="원인과 대응"
          helperText="원인 확인·해결 상태는 원인이 있어야 합니다. 비우면 원인 기록을 지웁니다."
          rows={5}
          maxCount={10000}
          enableCounter
          invalid={needsCause || !!causeError}
          invalidText={causeError || "원인 확인·해결로 바꾸려면 원인을 적어 주세요."}
          value={form.cause}
          onChange={(e) => set({ cause: e.target.value })}
        />
      </Stack>
    </Modal>
  );
}

// ── 연결 티켓 ────────────────────────────────────────────────────

function LinkedTickets({ problem, run }: { problem: Detail; run: Run }) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<TicketHit[] | null>(null);
  const [searchError, setSearchError] = useState("");
  const [busy, setBusy] = useState(false);
  const linked = new Set(problem.tickets.map((t) => t.id));

  async function search() {
    setBusy(true);
    setSearchError("");
    try {
      const page = await api<{ items: TicketHit[] }>("GET", `/tickets?scope=all&limit=10&query=${encodeURIComponent(term.trim())}`);
      setHits(page.items);
    } catch (failure) {
      setSearchError(failure instanceof ApiFailure && failure.fieldCode("query") === "TOO_SHORT" ? "두 글자 이상 입력하세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  const notFound = (failure: unknown) => (failure instanceof ApiFailure && failure.status === 404 ? "볼 수 없거나 없는 티켓입니다." : null);

  return (
    <div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">이 문제로 생긴 장애 티켓입니다. 연결하거나 빼면 티켓의 진행 내역에 내부 기록이 남습니다. 연결해도 티켓을 볼 수 있는 사람은 바뀌지 않습니다.</p>
      {problem.hiddenTickets > 0 ? (
        <InlineNotification className="mb-3" kind="info" lowContrast hideCloseButton title={`권한 밖 티켓 ${problem.hiddenTickets}건`} subtitle="내가 볼 수 없는 고객사의 티켓도 이 문제에 연결돼 있습니다." />
      ) : null}
      {problem.tickets.length ? (
        <Table size="md" aria-label="연결된 티켓">
          <TableHead>
            <TableRow>
              <TableHeader>티켓</TableHeader>
              <TableHeader>제목</TableHeader>
              <TableHeader>접수 경로</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>연결</TableHeader>
              <TableHeader />
            </TableRow>
          </TableHead>
          <TableBody>
            {problem.tickets.map((ticket) => (
              <TableRow key={ticket.id}>
                <TableCell className="whitespace-nowrap font-mono">{ticket.number}</TableCell>
                <TableCell>
                  <Link className="cds--link" href={`/ops/tickets/${ticket.id}`}>
                    {ticket.title}
                  </Link>
                </TableCell>
                <TableCell>{CHANNEL_NAMES[ticket.channel] ?? ticket.channel}</TableCell>
                <TableCell>
                  <Tag size="sm" type={STATUS_TAGS[ticket.status] ?? "gray"}>
                    {STATUS_NAMES[ticket.status] ?? ticket.status}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(ticket.linkedAt)}</TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" onClick={() => void run(() => api<Detail>("DELETE", `/problems/${problem.id}/tickets/${ticket.id}`), `${ticket.number} 연결을 뺐습니다.`, notFound)}>
                    빼기
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">{problem.hiddenTickets ? "내가 볼 수 있는 연결 티켓이 없습니다." : "연결된 티켓이 없습니다. 아래에서 티켓을 찾아 연결하세요."}</p>
      )}

      <div className="mt-6 max-w-2xl">
        <h3 className="mb-2 text-sm font-semibold">티켓 연결</h3>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (term.trim().length >= 2) void search();
          }}
        >
          <div className="flex-1">
            <TextInput id="problem-ticket-search" labelText="티켓 찾기" placeholder="TKT-12 또는 제목 일부" value={term} invalid={!!searchError} invalidText={searchError} onChange={(e) => setTerm(e.target.value)} />
          </div>
          <Button type="submit" kind="tertiary" size="md" disabled={term.trim().length < 2 || busy}>
            찾기
          </Button>
        </form>
        {hits && hits.length === 0 ? <p className="mt-2 text-sm text-(--cds-text-secondary)">찾은 티켓이 없습니다.</p> : null}
        {hits?.length ? (
          <ul className="mt-2 text-sm">
            {hits.map((hit) => (
              <li key={hit.id} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                <span className="font-mono text-xs text-(--cds-text-secondary)">{hit.number}</span>
                <span className="min-w-0 flex-1 break-words">{hit.title}</span>
                <Tag size="sm" type={STATUS_TAGS[hit.status] ?? "gray"}>
                  {STATUS_NAMES[hit.status] ?? hit.status}
                </Tag>
                {linked.has(hit.id) ? (
                  <span className="text-xs text-(--cds-text-helper)">연결됨</span>
                ) : (
                  <Button kind="ghost" size="sm" onClick={() => void run(() => api<Detail>("PUT", `/problems/${problem.id}/tickets/${hit.id}`), `${hit.number}을 연결했습니다.`, notFound)}>
                    연결
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

// ── 재발 방지 작업 ───────────────────────────────────────────────

function LinkedTasks({ problem, run }: { problem: Detail; run: Run }) {
  const { staff } = useTicketOptions();
  const [projectId, setProjectId] = useState("");
  const [tasks, setTasks] = useState<TaskHit[] | null>(null);
  const [taskError, setTaskError] = useState("");
  const [taskId, setTaskId] = useState("");
  const linked = new Set(problem.tasks.map((t) => t.id));
  const notFound = (failure: unknown) => (failure instanceof ApiFailure && failure.status === 404 ? "볼 수 없거나 없는 작업입니다." : null);

  const pickProject = (id: string) => {
    setProjectId(id);
    setTaskId("");
    setTasks(null);
    setTaskError("");
    if (!id) return;
    api<{ items: TaskHit[] }>("GET", `/projects/${id}/tasks`).then(
      (page) => setTasks(page.items),
      (failure) => setTaskError(failureText(failure)),
    );
  };
  const choices = tasks?.filter((t) => !linked.has(t.id)) ?? [];

  return (
    <div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">같은 장애가 다시 나지 않도록 하는 작업입니다. 작업을 누르면 그 프로젝트 화면에서 작업을 엽니다.</p>
      {problem.hiddenTasks > 0 ? <InlineNotification className="mb-3" kind="info" lowContrast hideCloseButton title={`권한 밖 작업 ${problem.hiddenTasks}건`} /> : null}
      {problem.tasks.length ? (
        <Table size="md" aria-label="재발 방지 작업">
          <TableHead>
            <TableRow>
              <TableHeader>작업</TableHeader>
              <TableHeader>담당자</TableHeader>
              <TableHeader>마감일</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>연결</TableHeader>
              <TableHeader />
            </TableRow>
          </TableHead>
          <TableBody>
            {problem.tasks.map((task) => (
              <TableRow key={task.id}>
                <TableCell>
                  <Link className="cds--link" href={`/ops/projects/${task.projectId}?task=${task.id}`}>
                    {task.title}
                  </Link>
                  <span className="block text-xs text-(--cds-text-helper)">{staff.projects.find((p) => p.id === task.projectId)?.name ?? ""}</span>
                </TableCell>
                <TableCell>{task.assignee?.name ?? <span className="text-(--cds-text-helper)">없음</span>}</TableCell>
                <TableCell className="whitespace-nowrap">{task.dueDate ?? "—"}</TableCell>
                <TableCell>
                  <Tag size="sm" type={task.status === "done" ? "green" : task.status === "in_progress" ? "blue" : "gray"}>
                    {TASK_STATUS_NAMES[task.status] ?? task.status}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(task.linkedAt)}</TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" onClick={() => void run(() => api<Detail>("DELETE", `/problems/${problem.id}/tasks/${task.id}`), `"${task.title}" 연결을 뺐습니다.`, notFound)}>
                    빼기
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">연결된 재발 방지 작업이 없습니다. 아래에서 프로젝트와 작업을 골라 연결하세요.</p>
      )}

      <div className="mt-6 max-w-2xl">
        <h3 className="mb-2 text-sm font-semibold">작업 연결</h3>
        <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
          <Select id="problem-task-project" labelText="프로젝트" value={projectId} onChange={(e) => pickProject(e.target.value)}>
            <SelectItem value="" text="프로젝트 고르기" />
            {staff.projects.map((p) => (
              <SelectItem key={p.id} value={p.id} text={p.name} />
            ))}
          </Select>
          <Select
            id="problem-task-pick"
            labelText="작업"
            disabled={!projectId || !tasks}
            invalid={!!taskError}
            invalidText={taskError}
            helperText={tasks && !choices.length ? "연결할 수 있는 작업이 없습니다." : undefined}
            value={taskId}
            onChange={(e) => setTaskId(e.target.value)}
          >
            <SelectItem value="" text={projectId && !tasks && !taskError ? "불러오는 중…" : "작업 고르기"} />
            {choices.map((t) => (
              <SelectItem key={t.id} value={t.id} text={`${t.title} · ${TASK_STATUS_NAMES[t.status] ?? t.status}`} />
            ))}
          </Select>
          <Button
            size="md"
            kind="tertiary"
            disabled={!taskId}
            onClick={async () => {
              const title = choices.find((t) => t.id === taskId)?.title ?? "";
              if (await run(() => api<Detail>("PUT", `/problems/${problem.id}/tasks/${taskId}`), `"${title}"을 재발 방지 작업으로 연결했습니다.`, notFound)) setTaskId("");
            }}
          >
            연결
          </Button>
        </div>
      </div>
    </div>
  );
}

