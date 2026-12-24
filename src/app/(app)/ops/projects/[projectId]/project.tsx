"use client";

import {
  Button, InlineNotification, ProgressBar, ProgressIndicator, ProgressStep, Select, SelectItem, SkeletonText, Stack, Tag, TextArea, TextInput, Toggle,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useViewer } from "@/components/viewer";
import { MonthlyWorkReport } from "@/components/work-report";
import { PROJECT_TABS, projectMilestones, projectTab, type ProjectTab, type ProjectTickets } from "@/lib/project-workspace";
import { DevelopmentWorkspace, ProjectCalendar, ProjectWorkList, useProjectWorkspace } from "./workspace-views";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ReasonModal } from "@/components/ticket-detail";
import {
  api, ApiFailure, CONFLICT_TEXT, dateTime, failureText, isConflict, newKey, STAGE_NAMES, STATUS_NAMES, STATUS_TAGS, TASK_STATUS_NAMES,
} from "@/lib/api";
import { failureLine } from "@/lib/failure";
import { invalidateTicketOptions, useTicketOptions } from "@/lib/options";
import { ResultToast } from "@/components/result-toast";
import { MembersEdit } from "@/components/project-members-edit";
import { DeploymentOverview } from "./deployment-overview";
import { ClearReleaseModal, DeploymentHistory, GithubSettings, ReleaseModal, ReleaseText, type CycleRelease, type DeploymentRecord, type RepoRef } from "./deployments";
import { RepositorySection, type RepoLink } from "./repositories";
import { ReleaseGroups } from "./release-groups";
import { Gantt } from "./gantt";
import { AgentPanel } from "./agent-panel";
import { Connections } from "./connections";
import { LocalFolders } from "./local-folders";
import { JiraImport } from "./jira-import";
import { TaskWorkPanel } from "./task-work-panel";
import type { TaskWork } from "@/lib/task-work";
import { IssueBadge, issueLocked, TaskIssue, type TaskGithub } from "./task-issue";

type Cycle = {
  id: string;
  number: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  scopeConfirmedAt: string | null;
  scopeReason: string | null;
  stage: string;
  confirmable: string | null;
  checks: {
    scopeConfirmed: boolean;
    tasks: { total: number; done: number };
    codeTickets: number;
    codeQaPassed?: number;
    codeDeployed?: number;
    tickets: { total: number; closed: number };
    confirmations: { stage: string; reason: string; confirmedAt: string }[];
  };
  release: CycleRelease;
  releases: { repository: RepoRef; deployment: DeploymentRecord; setBy: { name: string }; setAt: string | null; valid: boolean }[];
  releaseTargets: RepoRef[];
};
type ProjectView = {
  id: string;
  name: string;
  description: string | null;
  goal: string | null;
  targetDate: string | null;
  qaDate: string | null;
  releaseDate: string | null;
  isActive: boolean;
  version: number;
  members: { id: string; name: string; role: "owner" | "member" }[];
  repositories: RepoLink[];
  repository: { id: string; fullName: string; usable: boolean } | null;
  githubProjectId: string | null;
  canWrite: boolean;
  canManage: boolean;
  cycle: Cycle | null;
  pastCycles: { id: string; number: number; completedAt: string | null }[];
  counts: { tasks: Record<string, number>; openTickets: number; backlogTickets: number; backlogTasks: number };
};
export type Task = {
  id: string;
  projectId: string;
  cycleId: string | null;
  title: string;
  description: string | null;
  assignee: { id: string; name: string } | null;
  startDate: string | null;
  dueDate: string | null;
  status: string;
  progress: number;
  version: number;
  ticketCount: number;
  github: TaskGithub;
  parentTicket: { id: string; number: string; title: string } | null;
  predecessor: { id: string; title: string; status: string } | null;
};
export type TaskDetail = Task & { work: TaskWork; tickets: { id: string; number: string; title: string; status: string }[] };

const STAGES = ["planning", "development", "qa", "release", "notice", "done"];
const TAB_NAMES: Record<ProjectTab, string> = {
  overview: "개요", timeline: "타임라인", board: "칸반 보드", calendar: "캘린더", list: "목록", development: "개발", releases: "릴리즈", connections: "연동",
};
const STATUSES = ["todo", "in_progress", "done"];
type Note = { kind: "success" | "error" | "warning"; text: string };

/** SCR-22 프로젝트 개요 · SCR-23 작업 보드. 바꾸는 버튼은 canWrite(구성원)·canManage(담당자) 일 때만 보인다. */
export function Project({ projectId, isAdmin, initialTask, openAgent = false }: { projectId: string; isAdmin: boolean; initialTask?: string; openAgent?: boolean }) {
  const [project, setProject] = useState<ProjectView | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [dialog, setDialog] = useState<null | "scope" | "confirm" | "complete" | "edit" | "members">(null);
  const [releaseFor, setReleaseFor] = useState<null | { mode: "set" | "clear"; repository: RepoRef }>(null);
  const params = useSearchParams();
  const initialParent = params.get("parentTicket");
  const [parentId, setParentId] = useState(initialParent);
  const [taskEdit, setTaskEdit] = useState<Task | "new" | null>(() => initialParent ? "new" : null);
  const [importing, setImporting] = useState(false);
  const [agentTask, setAgentTask] = useState("");
  const viewer = useViewer();
  // 고르기 전에는 보기 모드를 따른다. 개인 모드면 내 작업부터 보인다.
  const [pickedPerson, setBoardPerson] = useState<string | null>(null);
  const boardPerson = pickedPerson ?? (viewer?.viewMode === "personal" ? viewer.id : "");
  const [boardCycle, setBoardCycle] = useState("current");
  const [revision, setRevision] = useState(0);
  const view = projectTab(params.get("tab"));
  const ticketRows = useProjectWorkspace<ProjectTickets>(taskEdit || view === "list" ? `/projects/${projectId}/workspace?revision=${revision}` : null);
  const closeTask = () => {
    setTaskEdit(null);
    setParentId(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has("parentTicket") || url.searchParams.has("task")) {
      url.searchParams.delete("parentTicket");
      url.searchParams.delete("task");
      url.searchParams.delete("open");
      window.history.replaceState(null, "", url);
    }
  };
  // 주소의 ?task= 로 들어오면(문제 상세의 재발 방지 작업 등) 처음 읽은 뒤 그 작업을 연다.
  const pendingTask = useRef(initialTask);

  const loaded = useRef(false);
  // 읽기 요청의 순번. 늦게 온 옛 응답이 새 내용을 덮지 않게 한다.
  const turn = useRef(0);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);

  /**
   * 프로젝트와 작업을 다시 읽는다. 한 번 읽은 뒤에는 실패해도 화면을 지우지 않고 알림만 띄운다
   * (열어 둔 창과 쓰던 글이 사라지지 않는다). 없어졌거나 볼 수 없게 된 프로젝트(404·403)만 화면을 대신한다.
   */
  const reload = useCallback(() => {
    const mine = ++turn.current;
    return Promise.all([api<ProjectView>("GET", `/projects/${projectId}`), api<{ items: Task[]; truncated: boolean }>("GET", `/projects/${projectId}/tasks`)]).then(
      ([view, list]) => {
        if (mine !== turn.current) return;
        loaded.current = true;
        setProject(view);
        setTasks(list.items);
        setTruncated(list.truncated);
        setError(null);
        setRevision((previous) => previous + 1);
        const wanted = pendingTask.current ? list.items.find((task) => task.id === pendingTask.current) : undefined;
        pendingTask.current = undefined;
        if (wanted) setTaskEdit(wanted);
      },
      (failure) => {
        if (mine !== turn.current) return;
        const gone = failure instanceof ApiFailure && (failure.status === 404 || failure.status === 403);
        if (!loaded.current || gone) setError(failure);
        else setNote({ kind: "warning", text: `최신 내용을 다시 읽지 못했습니다. ${failureText(failure)}` });
      },
    );
  }, [projectId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  /** 바꾸고 다시 읽는다. 충돌이면 최신 내용을 읽고 알린다. 한 번에 하나만 보낸다(끝나기 전에 다시 누르면 버린다). */
  const run = useCallback(
    async (action: () => Promise<unknown>, done: string | ((result: unknown) => string)) => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      setNote(null);
      try {
        const result = await action();
        await reload();
        setNote({ kind: "success", text: typeof done === "function" ? done(result) : done });
        return true;
      } catch (failure) {
        if (isConflict(failure)) {
          await reload();
          setNote({ kind: "warning", text: CONFLICT_TEXT });
        } else setNote({ kind: "error", text: failureLine(failure) });
        return false;
      } finally {
        running.current = false;
        setBusy(false);
        // 프로젝트의 주기·이름을 바꾸면 티켓 화면의 선택지도 달라진다.
        invalidateTicketOptions();
      }
    },
    [reload],
  );

  if (error) {
    const missing = error instanceof ApiFailure && error.status === 404;
    return (
      <div>
        <InlineNotification kind={missing ? "info" : "error"} lowContrast hideCloseButton title={missing ? "프로젝트를 찾을 수 없습니다." : failureText(error)} />
        <Link className="cds--link mt-4 inline-block" href="/ops/projects">
          프로젝트 목록으로
        </Link>
      </div>
    );
  }
  if (!project) return <SkeletonText paragraph lineCount={8} />;
  const cycle = project.cycle;
  const milestones = projectMilestones(project);
  const boardTasks = tasks.filter((task) => !boardPerson || (task.assignee?.id ?? "none") === boardPerson);
  const current = boardTasks.filter((task) => boardCycle === "all" || task.cycleId === (boardCycle === "current" ? cycle?.id : boardCycle || null));
  const backlog = boardCycle === "current" ? boardTasks.filter((task) => !task.cycleId) : [];
  // 나는 맡은 작업이 없어도 고를 수 있다. 빠지면 내 것만 거르면서 "전체"로 보인다.
  const boardPeople = [...new Map([
    ...(viewer ? [[viewer.id, "나"] as const] : []),
    ...tasks.flatMap((task) => task.assignee && task.assignee.id !== viewer?.id ? [[task.assignee.id, task.assignee.name] as const] : []),
  ])];
  const owners = project.members.filter((m) => m.role === "owner");
  const canAddTask = project.canWrite && project.isActive;
  const repos: RepoRef[] = project.repositories.map((l) => ({ id: l.repository.id, label: l.label, fullName: l.repository.fullName }));

  return (
    <article>
      <Link className="cds--link text-sm" href="/ops/projects">
        ← 프로젝트 목록으로
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="break-words text-2xl font-semibold">{project.name}</h1>
            {project.isActive ? null : <Tag type="gray">비활성</Tag>}
          </div>
          {project.goal ? <p className="mt-1 text-sm">{project.goal}</p> : null}
        </div>
        {project.canManage ? (
          <div className="flex gap-2">
            <Button kind="tertiary" size="md" onClick={() => setDialog("edit")}>
              프로젝트 편집
            </Button>
            <Button kind="ghost" size="md" onClick={() => setDialog("members")}>
              구성원 편집
            </Button>
          </div>
        ) : null}
      </div>
      {/* 결과는 화면 어디에서 눌러도 보이게 떠 있는 알림으로 보여 준다(티켓 상세와 같다). */}
      <ResultToast notice={note} onDismiss={() => setNote(null)} />

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="프로젝트 보기" className="flex max-w-full gap-1 overflow-x-auto border-b border-app-border">
          {PROJECT_TABS.map((tab) => (
            <Link key={tab} href={`?tab=${tab}`} scroll={false} aria-current={view === tab ? "page" : undefined}
              className={`shrink-0 border-b-2 px-3 py-2 text-sm ${view === tab ? "border-(--cds-link-primary) font-semibold" : "border-transparent hover:bg-app-surface-hover"}`}>{TAB_NAMES[tab]}</Link>
          ))}
        </nav>
        {canAddTask ? (
          <div className="flex gap-2">
            <Button size="md" kind="tertiary" onClick={() => setImporting(true)}>Jira에서 가져오기</Button>
            <Button size="md" onClick={() => { setParentId(null); setTaskEdit("new"); }}>새 작업</Button>
          </div>
        ) : null}
      </div>
      {importing ? <JiraImport projectId={project.id} isAdmin={isAdmin} onClose={() => setImporting(false)} onImported={(text, kind) => {
        setImporting(false);
        setNote({ kind, text });
        void reload();
      }} /> : null}
      {truncated && view !== "overview" ? (
        <InlineNotification className="mt-4" kind="info" lowContrast hideCloseButton title="작업이 많아 일부만 보입니다." subtitle={`${tasks.length.toLocaleString("ko-KR")}건까지 보여 주며, 끝난 작업부터 빠집니다.`} />
      ) : null}
      {view === "overview" ? <>
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        <Box title="개요">
          <dl className="text-sm">
            <Fact label="목표일" value={project.targetDate ?? "—"} />
            <Fact label="검증 예정일" value={project.qaDate ?? "—"} />
            <Fact label="운영 배포 예정일" value={project.releaseDate ?? "—"} />
            <Fact label="담당자" value={owners.map((m) => m.name).join(", ") || "—"} />
            <Fact label="구성원" value={project.members.filter((m) => m.role === "member").map((m) => m.name).join(", ") || "—"} />
            <Fact label="GitHub 저장소" value={<Link className="cds--link" href="?tab=connections" scroll={false}>{repos.length ? repos.map((r) => r.label).join(", ") : "연결 안 함"}</Link>} />
          </dl>
          {project.description ? <p className="mt-2 whitespace-pre-wrap break-words text-sm text-app-emphasis">{project.description}</p> : null}
        </Box>
        <Box title="작업">
          <dl className="text-sm">
            {STATUSES.map((status) => (
              <Fact key={status} label={TASK_STATUS_NAMES[status]} value={`${project.counts.tasks[status] ?? 0}건`} />
            ))}
            <Fact label="백로그 작업 (미완료)" value={`${project.counts.backlogTasks}건`} />
          </dl>
        </Box>
        <Box title="연결된 티켓">
          <dl className="text-sm">
            <Fact label="미처리" value={<Link className="cds--link" href={`/ops/tickets?project=${project.id}&open=true`}>{project.counts.openTickets}건</Link>} />
            <Fact label="백로그 (미처리)" value={<Link className="cds--link" href={`/ops/tickets?project=${project.id}&cycle=backlog&open=true`}>{project.counts.backlogTickets}건</Link>} />
            {cycle ? <Fact label={`주기 ${cycle.number}`} value={<Link className="cds--link" href={`/ops/tickets?project=${project.id}&cycle=${cycle.id}`}>{cycle.checks.tickets.total}건 (종료 {cycle.checks.tickets.closed})</Link>} /> : null}
          </dl>
        </Box>
      </div>

      {cycle ? <CycleSection project={project} cycle={cycle} onAction={setDialog} onRelease={(mode, repository) => setReleaseFor({ mode, repository })} /> : null}

      <MonthlyWorkReport staff projectId={project.id} compact />
      </> : null}

      {view === "connections" ? (
        <Connections project={{ id: project.id, name: project.name }} isAdmin={isAdmin} linked={project.repositories.length}>
          <RepositorySection projectId={project.id} links={project.repositories} members={project.members} canManage={project.canManage} run={run} />
          <GithubSettings key={project.version} project={project} run={run} />
          <LocalFolders repositories={project.repositories.map(({ repository }) => repository.fullName)} />
        </Connections>
      ) : null}

      {view === "timeline" ? (
        <section className="mt-6">
          <h2 className="mb-1 text-lg font-semibold">일정</h2>
          <p className="mb-3 text-sm text-(--cds-text-secondary)">주기와 백로그를 가리지 않고 이 프로젝트의 작업을 시작일·마감일로 그립니다. 날짜가 하나만 있으면 그 날 하루로 그립니다.</p>
          <Gantt projectId={project.id} canWrite={project.canWrite} milestones={milestones} onChanged={() => void reload()} />
        </section>
      ) : null}

      {view === "releases" ? (
        <section className="mt-6">
          {repos.length ? <DeploymentOverview key={project.id} projectId={project.id} /> : null}
          <ReleaseGroups projectId={project.id} />
          <h2 className="mb-1 mt-8 text-lg font-semibold">배포 이력</h2>
          <DeploymentHistory projectId={project.id} repositories={repos} />
        </section>
      ) : null}

      {view === "calendar" ? <ProjectCalendar tasks={tasks} milestones={milestones} onOpenTask={setTaskEdit} /> : null}
      {view === "list" ? (ticketRows?.error ? <InlineNotification kind="error" title={ticketRows.error} hideCloseButton lowContrast /> :
        ticketRows?.data ? <ProjectWorkList tickets={ticketRows.data.items} tasks={tasks} onOpenTask={setTaskEdit} /> : <SkeletonText paragraph lineCount={5} />) : null}
      {view === "development" ? <>
        {project.canWrite && <section className="mt-6 space-y-3" aria-label="로컬 개발·QA">
          <h2 className="text-lg font-semibold">개발·QA</h2>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1">
              <Select id="agent-task" labelText="로컬에서 실행할 작업" value={agentTask} onChange={(e) => setAgentTask(e.target.value)}>
                <SelectItem value="" text="작업 선택" />
                {tasks.map((item) => <SelectItem value={item.id} text={item.title} key={item.id} />)}
              </Select>
            </div>
            <Button size="md" disabled={!tasks.some((item) => item.id === agentTask)}
              onClick={() => setTaskEdit(tasks.find((item) => item.id === agentTask) ?? null)}>개발·QA 열기</Button>
          </div>
        </section>}
        <DevelopmentWorkspace projectId={project.id} />
      </> : null}

      {view === "board" ? (
        <>
          <section className="mt-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">칸반 보드</h2>
              <div className="flex flex-wrap items-end gap-2">
                <Select id="board-cycle" size="md" labelText="주기" value={boardCycle} onChange={(event) => setBoardCycle(event.target.value)}>
                  <SelectItem value="current" text={cycle ? `현재 주기 ${cycle.number}` : "현재 주기"} />
                  <SelectItem value="all" text="전체 작업" /><SelectItem value="" text="백로그" />
                  {project.pastCycles.map((past) => <SelectItem key={past.id} value={past.id} text={`주기 ${past.number} (완료)`} />)}
                </Select>
                <Select id="board-assignee" size="md" labelText="담당자" value={boardPerson} onChange={(event) => setBoardPerson(event.target.value)}>
                  <SelectItem value="" text="전체" /><SelectItem value="none" text="미지정" />
                  {boardPeople.map(([id, name]) => <SelectItem key={id} value={id} text={name} />)}
                </Select>
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              {STATUSES.map((status) => {
                const column = current.filter((task) => task.status === status);
                return (
                  <div key={status} className="bg-app-surface-muted p-3">
                    <h3 className="mb-2 text-sm font-semibold">
                      {TASK_STATUS_NAMES[status]} <span className="font-normal text-(--cds-text-secondary)">{column.length}</span>
                    </h3>
                    <ul className="flex flex-col gap-2">
                      {column.map((task) => (
                        <TaskCard key={task.id} task={task} canWrite={project.canWrite} onOpen={() => setTaskEdit(task)} onStatus={(next) => run(() => api("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: task.version, status: next } }), `"${task.title}"을 ${TASK_STATUS_NAMES[next]}(으)로 옮겼습니다.`)} />
                      ))}
                    </ul>
                    {column.length === 0 ? <p className="py-4 text-center text-xs text-(--cds-text-helper)">없음</p> : null}
                  </div>
                );
              })}
            </div>
          </section>

          {boardCycle === "current" ? <section className="mt-10">
            <h2 className="mb-1 text-lg font-semibold">백로그</h2>
            <p className="mb-3 text-sm text-(--cds-text-secondary)">아직 주기에 넣지 않은 작업입니다. 작업을 열어 주기로 옮길 수 있습니다.</p>
            {backlog.length ? (
              <ul className="grid gap-2 md:grid-cols-2">
                {backlog.map((task) => (
                  <TaskCard key={task.id} task={task} canWrite={project.canWrite} onOpen={() => setTaskEdit(task)} onStatus={(next) => run(() => api("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: task.version, status: next } }), `"${task.title}"을 ${TASK_STATUS_NAMES[next]}(으)로 옮겼습니다.`)} />
                ))}
              </ul>
            ) : (
              <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">백로그가 비어 있습니다.</p>
            )}
          </section> : null}
        </>
      ) : null}

      {view === "overview" && project.pastCycles.length ? (
        <section className="mt-10">
          <h2 className="mb-3 text-lg font-semibold">지난 주기</h2>
          <ul className="text-sm">
            {project.pastCycles.map((past) => (
              <li key={past.id} className="flex flex-wrap gap-3 border-b border-(--cds-border-subtle-00) py-2">
                <span className="font-semibold">주기 {past.number}</span>
                <span className="text-(--cds-text-secondary)">완료 {dateTime(past.completedAt)}</span>
                <Link className="cds--link" href={`/ops/tickets?project=${project.id}&cycle=${past.id}`}>
                  티켓 보기
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {cycle && dialog === "scope" ? (
        <ReasonModal
          open
          heading={`주기 ${cycle.number} 개발 범위 확정`}
          label="확정 근거"
          helper="이번 주기에 할 일을 확정한 근거를 남깁니다. 확정하면 개발 단계로 넘어갑니다."
          submitText="범위 확정"
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            const ok = await run(() => api("POST", `/cycles/${cycle.id}/scope`, { body: { reason } }), "개발 범위를 확정했습니다.");
            if (ok) setDialog(null);
            return ok;
          }}
        />
      ) : null}
      {cycle && cycle.confirmable && dialog === "confirm" ? (
        <ReasonModal
          open
          heading={`${STAGE_NAMES[cycle.confirmable]} 근거 기록`}
          label="근거"
          helper={
            cycle.confirmable === "notice"
              ? "이 주기에 연결된 티켓이 없어 고객 안내를 근거 기록으로 확인합니다."
              : "이 주기에는 연결된 코드 변경이 없어 담당자가 근거를 기록합니다."
          }
          submitText="기록"
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            const ok = await run(() => api("POST", `/cycles/${cycle.id}/confirmations`, { body: { stage: cycle.confirmable, reason } }), `${STAGE_NAMES[cycle.confirmable!]} 근거를 기록했습니다.`);
            if (ok) setDialog(null);
            return ok;
          }}
        />
      ) : null}
      {cycle && dialog === "complete" ? (
        <ReasonModal
          open
          heading={`주기 ${cycle.number} 완료`}
          helper={`주기를 닫고 주기 ${cycle.number + 1}을 엽니다. 완료한 주기의 티켓이 다시 열리면 백로그로 옮겨집니다.`}
          submitText="주기 완료"
          onClose={() => setDialog(null)}
          onSubmit={async () => {
            const ok = await run(() => api("POST", `/cycles/${cycle.id}/complete`), `주기 ${cycle.number}을 완료했습니다.`);
            if (ok) setDialog(null);
            return ok;
          }}
        />
      ) : null}
      {cycle && releaseFor?.mode === "set" ? (
        <ReleaseModal
          projectId={project.id}
          repository={releaseFor.repository}
          cycleNumber={cycle.number}
          current={cycle.releases.find((r) => r.repository.id === releaseFor.repository.id)?.deployment.id ?? null}
          referenceOnly={cycle.checks.codeTickets > 0}
          onClose={() => setReleaseFor(null)}
          onSubmit={(deploymentId) =>
            run(() => api("PUT", `/projects/${project.id}/cycles/${cycle.id}/release`, { body: { deploymentId } }), `주기 ${cycle.number}의 ${releaseFor.repository.label} 운영 반영 근거를 지정했습니다.`)
          }
        />
      ) : null}
      {cycle && releaseFor?.mode === "clear" ? (
        <ClearReleaseModal
          cycleNumber={cycle.number}
          label={releaseFor.repository.label}
          onClose={() => setReleaseFor(null)}
          onSubmit={() =>
            run(
              () => api("DELETE", `/projects/${project.id}/cycles/${cycle.id}/release?repository=${encodeURIComponent(releaseFor.repository.id)}`),
              `주기 ${cycle.number}의 ${releaseFor.repository.label} 운영 반영 근거 지정을 풀었습니다.`,
            )
          }
        />
      ) : null}
      {dialog === "edit" ? <ProjectEdit project={project} onClose={() => setDialog(null)} run={run} busy={busy} /> : null}
      {dialog === "members" ? <MembersEdit project={project} onClose={() => setDialog(null)} run={run} busy={busy} /> : null}
      {taskEdit ? <TaskModal openAgent={taskEdit !== "new" && ((view === "development" && taskEdit.id === agentTask) || (openAgent && taskEdit.id === initialTask))} project={project} isAdmin={isAdmin} task={taskEdit === "new" ? null : taskEdit} tasks={tasks} parentId={parentId} tickets={ticketRows?.data?.items ?? []} onClose={closeTask}
        onSaved={async (done) => { await reload(); if (done) setNote({ kind: "success", text: done }); }} /> : null}
    </article>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border border-(--cds-border-subtle-00) p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1">
      <dt className="text-(--cds-text-secondary)">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

// ── 주기 단계 ───────────────────────────────────────────────────

function CycleSection({
  project,
  cycle,
  onAction,
  onRelease,
}: {
  project: ProjectView;
  cycle: Cycle;
  onAction(dialog: "scope" | "confirm" | "complete"): void;
  onRelease(mode: "set" | "clear", repository: RepoRef): void;
}) {
  const hasRepos = project.repositories.length > 0;
  const index = STAGES.indexOf(cycle.stage);
  const confirmed = (stage: string) => cycle.checks.confirmations.find((c) => c.stage === stage);
  const { tasks, tickets } = cycle.checks;
  const evidence = (stage: string) => {
    const row = confirmed(stage);
    return row ? `근거 기록 · ${row.reason} (${dateTime(row.confirmedAt)})` : null;
  };
  const rows: { stage: string; text: string; action?: ReactNode; extra?: ReactNode }[] = [
    {
      stage: "planning",
      text: cycle.scopeConfirmedAt ? `범위 확정 · ${cycle.scopeReason ?? ""} (${dateTime(cycle.scopeConfirmedAt)})` : "개발 범위를 아직 확정하지 않았습니다.",
      action:
        !cycle.scopeConfirmedAt && project.canWrite ? (
          <Button size="sm" onClick={() => onAction("scope")}>
            개발 범위 확정
          </Button>
        ) : undefined,
    },
    { stage: "development", text: tasks.total ? `작업 ${tasks.done}/${tasks.total} 완료` : "이 주기에 작업이 없습니다. 작업이 1건 이상이고 모두 완료되어야 넘어갑니다." },
    {
      stage: "qa",
      text: cycle.checks.codeTickets
        ? `코드 변경 티켓 QA 통과 ${cycle.checks.codeQaPassed ?? 0}/${cycle.checks.codeTickets}`
        : (evidence("qa") ?? "코드 변경이 없어 근거 기록으로 확인합니다."),
    },
    {
      stage: "release",
      text: cycle.checks.codeTickets
        ? `코드 변경 티켓 운영 반영 ${cycle.checks.codeDeployed ?? 0}/${cycle.checks.codeTickets}`
        : hasRepos
          ? cycle.releaseTargets.length
            ? `코드 변경 티켓이 없어 대상 저장소 ${cycle.releaseTargets.length}개 모두에 운영 배포를 지정해야 넘어갑니다.`
            : "코드 변경 티켓이 없어 저장소의 운영 배포 하나 이상을 근거로 지정해야 넘어갑니다."
          : (evidence("release") ?? "코드 변경이 없어 근거 기록으로 확인합니다."),
      extra: hasRepos ? <ReleaseRows project={project} cycle={cycle} onRelease={onRelease} /> : undefined,
    },
    { stage: "notice", text: tickets.total ? `연결된 티켓 ${tickets.closed}/${tickets.total} 종료` : (evidence("notice") ?? "연결된 티켓이 없어 근거 기록으로 확인합니다.") },
  ];
  return (
    <section className="mt-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          주기 {cycle.number} · 지금 단계 <span className="text-(--cds-link-primary)">{STAGE_NAMES[cycle.stage]}</span>
        </h2>
        <div className="flex gap-2">
          {cycle.confirmable && project.canWrite ? (
            <Button size="md" kind="tertiary" onClick={() => onAction("confirm")}>
              {STAGE_NAMES[cycle.confirmable]} 근거 기록
            </Button>
          ) : null}
          {cycle.stage === "done" && project.canManage ? (
            <Button size="md" onClick={() => onAction("complete")}>
              주기 완료
            </Button>
          ) : null}
        </div>
      </div>
      <ProgressIndicator currentIndex={index} spaceEqually>
        {STAGES.map((stage) => (
          <ProgressStep key={stage} label={STAGE_NAMES[stage]} />
        ))}
      </ProgressIndicator>
      <ul className="mt-4 text-sm">
        {rows.map((row) => {
          const i = STAGES.indexOf(row.stage);
          return (
            <li key={row.stage} className="flex flex-wrap items-center justify-between gap-2 border-b border-(--cds-border-subtle-00) py-2">
              <span className="flex min-w-0 flex-1">
                <span className="mr-2 inline-block w-20 shrink-0 font-semibold">{STAGE_NAMES[row.stage]}</span>
                <span className="min-w-0 flex-1">
                  {row.text ? (
                    <span className={i < index ? "text-app-success" : i === index ? "" : "text-(--cds-text-helper)"}>
                      {i < index ? "✓ " : ""}
                      {row.text}
                    </span>
                  ) : null}
                  {row.extra}
                </span>
              </span>
              {row.action}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-(--cds-text-helper)">단계는 매번 다시 계산합니다. 작업을 되돌리거나 티켓이 다시 열리면 가장 이른 미충족 단계로 돌아갑니다.</p>
    </section>
  );
}

/**
 * 저장소가 연결된 프로젝트의 운영 반영 근거(F-24, 코드·상태 정의서 19.5). 대상 저장소마다 운영 배포 하나를 지정한다.
 * 대상 저장소가 없으면 연결한 저장소 모두를 보여 주고, 하나 이상 지정하면 된다. 코드 변경 티켓이 있는 주기에서는 참고 기록이다.
 */
function ReleaseRows({ project, cycle, onRelease }: { project: ProjectView; cycle: Cycle; onRelease(mode: "set" | "clear", repository: RepoRef): void }) {
  const editable = project.canWrite && cycle.status === "open";
  const referenceOnly = cycle.checks.codeTickets > 0;
  const linked = project.repositories.map((l) => ({ id: l.repository.id, label: l.label, fullName: l.repository.fullName }));
  const rows = cycle.releaseTargets.length ? cycle.releaseTargets : linked;
  // 대상이 아니어도 지정한 저장소는 함께 보여 준다(빼기 전 지정 등).
  for (const release of cycle.releases) if (!rows.some((r) => r.id === release.repository.id)) rows.push(release.repository);
  const canSet = (id: string) => linked.some((l) => l.id === id);
  return (
    <div className="mt-1 flex flex-col gap-2">
      {referenceOnly ? <span className="text-xs text-(--cds-text-helper)">코드 변경 티켓이 있는 주기라 배포 지정은 참고 기록입니다. 단계는 티켓마다의 운영 반영 확인으로 판단합니다.</span> : null}
      <ul className="flex flex-col gap-1">
        {rows.map((repo) => {
          const release = cycle.releases.find((r) => r.repository.id === repo.id) ?? null;
          return (
            <li key={repo.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="w-16 shrink-0 font-semibold" title={repo.fullName}>
                {repo.label}
              </span>
              <span className="min-w-0 flex-1 text-xs">
                {release ? (
                  <ReleaseText release={release} />
                ) : (
                  <span className={referenceOnly || !cycle.releaseTargets.length ? "text-(--cds-text-helper)" : "text-app-danger-emphasis"}>{cycle.releaseTargets.length && !referenceOnly ? "지정 필요" : "지정 안 함"}</span>
                )}
                {release && !release.valid ? <span className="ml-2 text-app-danger-emphasis">다시 배포한 기록을 지정하세요.</span> : null}
              </span>
              {editable && canSet(repo.id) ? (
                <span className="flex gap-1">
                  <Button size="sm" kind="tertiary" onClick={() => onRelease("set", repo)}>
                    {release ? "다른 배포" : "운영 배포 지정"}
                  </Button>
                  {release ? (
                    <Button size="sm" kind="ghost" onClick={() => onRelease("clear", repo)}>
                      해제
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ── 작업 ────────────────────────────────────────────────────────

function TaskCard({ task, canWrite, onOpen, onStatus }: { task: Task; canWrite: boolean; onOpen(): void; onStatus(status: string): Promise<boolean> }) {
  const locked = issueLocked(task.github);
  return (
    <li className="bg-app-surface p-3 shadow-[0_1px_2px_rgba(0,0,0,0.15)]">
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="cds--link text-left text-sm font-semibold" onClick={onOpen}>
          {task.title}
        </button>
        <IssueBadge github={task.github} />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-(--cds-text-secondary)">
        <span>{task.assignee?.name ?? "담당자 없음"}</span>
        {task.dueDate ? <span>마감 {task.dueDate}</span> : null}
        {task.parentTicket ? <Link className="cds--link" href={`/ops/tickets/${task.parentTicket.id}`}>{task.parentTicket.number}</Link> : null}
        {task.predecessor && task.predecessor.status !== "done" ? <span>선행 작업 대기 · {task.predecessor.title}</span> : null}
        {task.ticketCount ? <span>티켓 {task.ticketCount}건</span> : null}
      </div>
      <ProgressBar className="mt-2" size="small" label={`진척률 ${task.progress}%`} hideLabel value={task.progress} max={100} />
      {canWrite ? (
        <Select id={`task-status-${task.id}`} className="mt-2" size="sm" labelText="상태" hideLabel value={task.status} onChange={(e) => void onStatus(e.target.value)}>
          {STATUSES.map((status) => (
            <SelectItem key={status} value={status} text={TASK_STATUS_NAMES[status]} disabled={status === "done" && locked && task.github?.issueState !== "closed" && task.status !== "done"} />
          ))}
        </Select>
      ) : null}
      {locked && canWrite && task.status !== "done" ? <p className="mt-1 text-xs text-(--cds-text-helper)">이슈를 닫고 작업 상세에서 완료 조건을 확인하세요.</p> : null}
    </li>
  );
}

type TaskForm = { title: string; description: string; assigneeId: string; startDate: string; dueDate: string; status: string; progress: string; cycleId: string; parentTicketId: string; predecessorId: string };

function TaskModal({ openAgent, project, isAdmin, task, tasks, parentId, tickets, onClose, onSaved }: { openAgent: boolean; project: ProjectView; isAdmin: boolean; task: Task | null;
  tasks: Task[]; parentId: string | null; tickets: ProjectTickets["items"]; onClose(): void; onSaved(done?: string): Promise<void> }) {
  const { staff } = useTicketOptions();
  const original: TaskForm = {
    title: task?.title ?? "",
    description: task?.description ?? "",
    assigneeId: task?.assignee?.id ?? "",
    startDate: task?.startDate ?? "",
    dueDate: task?.dueDate ?? "",
    status: task?.status ?? "todo",
    progress: String(task?.progress ?? 0),
    cycleId: task ? (task.cycleId ?? "") : (project.cycle?.id ?? ""),
    parentTicketId: task?.parentTicket?.id ?? parentId ?? "",
    predecessorId: task?.predecessor?.id ?? "",
  };
  const [initial, setInitial] = useState(original);
  const [form, setForm] = useState(original);
  const [version, setVersion] = useState(task?.version ?? 0);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef("");
  const set = (patch: Partial<TaskForm>) => setForm((current) => ({ ...current, ...patch }));
  const editable = project.canWrite;

  const [showWork, setShowWork] = useState<false | "work" | "agent">(openAgent ? "agent" : false);
  const [detailTick, setDetailTick] = useState(0);
  useEffect(() => {
    if (!task) return;
    api<TaskDetail>("GET", `/tasks/${task.id}`).then((next) => {
      setDetail(next);
      // 이슈 연결·동기화로 작업이 바뀌었으면 그 버전으로 저장한다(바꾼 칸만 보내므로 덮어쓰지 않는다).
      if (detailTick > 0) setVersion(next.version);
    }, () => undefined);
  }, [task, detailTick]);
  const github = detail?.github ?? task?.github ?? null;
  const locked = issueLocked(github);

  const progress = Number(form.progress);
  const progressOk = form.status === "done" || (Number.isInteger(progress) && progress >= 0 && progress <= 100);
  const datesOk = !form.startDate || !form.dueDate || form.dueDate >= form.startDate;
  const cycleChoices: { id: string; text: string }[] = [{ id: "", text: "백로그" }];
  if (project.cycle) cycleChoices.push({ id: project.cycle.id, text: `주기 ${project.cycle.number} (진행 중)` });
  if (task?.cycleId && !cycleChoices.some((c) => c.id === task.cycleId)) {
    const past = project.pastCycles.find((c) => c.id === task.cycleId);
    cycleChoices.push({ id: task.cycleId, text: past ? `주기 ${past.number} (완료)` : "지난 주기" });
  }
  const people = task?.assignee && !staff.people.some((p) => p.id === task.assignee!.id) ? [...staff.people, { ...task.assignee, role: "" }] : staff.people;

  async function save() {
    setBusy(true);
    setError(null);
    const fields: Record<string, unknown> = {
      title: form.title.trim(),
      description: form.description.trim() || null,
      assigneeId: form.assigneeId || null,
      startDate: form.startDate || null,
      dueDate: form.dueDate || null,
      status: form.status,
      ...(form.status === "done" ? {} : { progress }),
      cycleId: form.cycleId || null,
      parentTicketId: form.parentTicketId || null,
      predecessorId: form.predecessorId || null,
    };
    try {
      if (task) {
        // 바꾼 칸만 보낸다.
        const changed = Object.fromEntries(
          Object.entries(fields).filter(([name]) => {
            const before = name === "progress" ? Number(initial.progress) : name === "title" ? initial.title : (initial[name as keyof TaskForm] || null);
            return before !== fields[name];
          }),
        );
        await api("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: version, ...changed } });
      } else {
        key.current ||= newKey();
        await api("POST", `/projects/${project.id}/tasks`, { body: Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)), idempotencyKey: key.current });
      }
      await onSaved(task ? "작업을 저장했습니다." : "작업을 등록했습니다.");
      onClose();
    } catch (failure) {
      if (isConflict(failure) && task) {
        const fresh = await api<TaskDetail>("GET", `/tasks/${task.id}`).catch(() => null);
        if (fresh) setVersion(fresh.version);
        setError({ kind: "warning", text: "다른 사람이 먼저 이 작업을 바꿨습니다. 다시 저장하면 내가 고친 칸으로 덮어씁니다." });
        void onSaved();
      } else setError({ kind: "error", text: failureLine(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="md"
      modalHeading={task ? "작업" : "새 작업"}
      primaryButtonText={editable && !showWork ? (task ? "저장" : "등록") : "닫기"}
      secondaryButtonText={editable && !showWork ? "취소" : undefined}
      primaryButtonDisabled={editable && !showWork && (busy || !form.title.trim() || !progressOk || !datesOk)}
      onRequestClose={onClose}
      onRequestSubmit={() => (editable && !showWork ? void save() : onClose())}
    >
      <Stack gap={5}>
        {error ? <InlineNotification kind={error.kind} lowContrast hideCloseButton title={error.text} role="alert" /> : null}
        {task && <div className="flex flex-wrap">
          <Button size="sm" kind={showWork ? "ghost" : "secondary"} onClick={() => setShowWork(false)}>기본 정보</Button>
          <Button size="sm" kind={showWork === "work" ? "secondary" : "ghost"} disabled={!detail}
            onClick={() => setShowWork("work")}>원본·개발·인계{detail?.work.missing.length ? " · 확인 필요" : ""}</Button>
          {editable && <Button size="sm" kind={showWork === "agent" ? "secondary" : "ghost"} disabled={!detail}
            onClick={() => setShowWork("agent")}>개발·QA</Button>}
        </div>}
        {showWork === "agent" && !detail ? <p>작업을 불러오고 있습니다.</p> : showWork === "agent" && detail ? (
          <AgentPanel task={detail} onChange={(next) => {
            setDetail(next);
            setVersion(next.version);
            if (next.status !== detail.status) {
              const fields = { status: next.status, progress: String(next.progress) };
              setInitial((current) => ({ ...current, ...fields }));
              set(fields);
            }
            void onSaved();
          }} />
        ) : showWork && detail ? (
          <TaskWorkPanel task={detail} members={project.members} editable={editable} onChange={(next) => {
            setDetail(next);
            setVersion(next.version);
            const fields: Partial<TaskForm> = {};
            if (next.assignee?.id !== detail.assignee?.id) fields.assigneeId = next.assignee?.id ?? "";
            if (next.status !== detail.status) Object.assign(fields, { status: next.status, progress: String(next.progress) });
            setInitial((current) => ({ ...current, ...fields }));
            set(fields);
            void onSaved();
          }} />
        ) : <>
        {locked ? (
          <InlineNotification
            kind="info"
            lowContrast
            hideCloseButton
            title="GitHub 이슈와 연결된 작업입니다."
            subtitle="제목은 GitHub에서 바꿉니다. 이슈를 닫은 뒤 개발 기록이 있으면 검증과 리뷰, QA를 마쳐야 완료할 수 있습니다."
          />
        ) : null}
        <TextInput
          id="task-title"
          labelText="제목"
          maxLength={200}
          readOnly={!editable || locked}
          helperText={locked ? "GitHub 이슈 제목을 따릅니다." : undefined}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <TextArea id="task-description" labelText="설명 (선택)" rows={3} maxCount={5000} readOnly={!editable} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        <div className="grid gap-4 md:grid-cols-2">
          <Select id="task-assignee" labelText="담당자" disabled={!editable} value={form.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })}>
            <SelectItem value="" text="담당자 없음" />
            {people.map((person) => (
              <SelectItem key={person.id} value={person.id} text={person.name} />
            ))}
          </Select>
          <Select id="task-cycle" labelText="주기" disabled={!editable} value={form.cycleId} onChange={(e) => set({ cycleId: e.target.value })}>
            {cycleChoices.map((c) => (
              <SelectItem key={c.id} value={c.id} text={c.text} />
            ))}
          </Select>
          <Select id="task-parent" labelText="상위 요청 티켓" disabled={!editable} value={form.parentTicketId} onChange={(e) => set({ parentTicketId: e.target.value })}>
            <SelectItem value="" text="연결 없음" />
            {form.parentTicketId && !tickets.some((ticket) => ticket.id === form.parentTicketId) ? <SelectItem value={form.parentTicketId} text={task?.parentTicket?.number ?? "선택한 요청 티켓"} /> : null}
            {tickets.map((ticket) => <SelectItem key={ticket.id} value={ticket.id} text={`${ticket.number} · ${ticket.title}`} />)}
          </Select>
          <Select id="task-predecessor" labelText="선행 작업" disabled={!editable} value={form.predecessorId} onChange={(e) => set({ predecessorId: e.target.value })}>
            <SelectItem value="" text="없음" />
            {task?.predecessor && !tasks.some((item) => item.id === task.predecessor?.id) ? <SelectItem value={task.predecessor.id} text={task.predecessor.title} /> : null}
            {tasks.filter((candidate) => candidate.id !== task?.id).map((candidate) => <SelectItem key={candidate.id} value={candidate.id} text={candidate.title} />)}
          </Select>
          <TextInput id="task-start" type="date" labelText="시작일" readOnly={!editable} value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />
          <TextInput id="task-due" type="date" labelText="마감일" readOnly={!editable} value={form.dueDate} invalid={!datesOk} invalidText="시작일보다 앞설 수 없습니다." onChange={(e) => set({ dueDate: e.target.value })} />
          <Select id="task-status" labelText="상태" disabled={!editable} value={form.status} onChange={(e) => set({ status: e.target.value })}>
            {STATUSES.map((status) => (
              <SelectItem key={status} value={status} text={TASK_STATUS_NAMES[status]} disabled={status === "done" && initial.status !== "done" && ((locked && github?.issueState !== "closed") || !!detail?.work.missing.length)} />
            ))}
          </Select>
          <TextInput
            id="task-progress"
            labelText="진척률 (%)"
            inputMode="numeric"
            helperText={form.status === "done" ? "완료하면 100%가 됩니다." : "0 ~ 100"}
            disabled={!editable || form.status === "done"}
            value={form.status === "done" ? "100" : form.progress}
            invalid={!progressOk}
            invalidText="0에서 100 사이로 적어 주세요."
            onChange={(e) => set({ progress: e.target.value.replace(/\D/g, "") })}
          />
        </div>
        {task ? (
          <TaskIssue
            taskId={task.id}
            summary={github}
            repositories={project.repositories.filter((l) => l.usable).map((l) => ({ id: l.repository.id, label: l.label, fullName: l.repository.fullName, isDefault: l.isDefault }))}
            canWrite={editable}
            isAdmin={isAdmin}
            onChanged={() => {
              setDetailTick((n) => n + 1);
              void onSaved();
            }}
          />
        ) : null}
        {task ? (
          <div>
            <p className="cds--label">연결된 티켓</p>
            {detail?.tickets.length ? (
              <ul className="text-sm">
                {detail.tickets.map((ticket) => (
                  <li key={ticket.id} className="flex items-center gap-2 py-1">
                    <span className="font-mono text-xs text-(--cds-text-secondary)">{ticket.number}</span>
                    <Link className="cds--link" href={`/ops/tickets/${ticket.id}`}>
                      {ticket.title}
                    </Link>
                    <Tag size="sm" type={STATUS_TAGS[ticket.status]}>
                      {STATUS_NAMES[ticket.status]}
                    </Tag>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-(--cds-text-secondary)">{detail ? "연결된 티켓이 없습니다. 티켓 상세의 분류·배정에서 이 작업을 고르면 연결됩니다." : "불러오는 중…"}</p>
            )}
          </div>
        ) : null}
        </>}
      </Stack>
    </Modal>
  );
}

// ── 프로젝트 편집 ───────────────────────────────────────────────

type Run = (action: () => Promise<unknown>, done: string) => Promise<boolean>;

function ProjectEdit({ project, onClose, run, busy }: { project: ProjectView; onClose(): void; run: Run; busy: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState({ name: project.name, goal: project.goal ?? "", targetDate: project.targetDate ?? "", qaDate: project.qaDate ?? "", releaseDate: project.releaseDate ?? "", description: project.description ?? "", isActive: project.isActive });
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  return (
    <Modal
      open
      modalHeading="프로젝트 편집"
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={!form.name.trim() || busy}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        const body: Record<string, unknown> = { expectedVersion: project.version };
        if (form.name.trim() !== project.name) body.name = form.name.trim();
        if (form.goal.trim() !== (project.goal ?? "")) body.goal = form.goal.trim();
        if (form.description.trim() !== (project.description ?? "")) body.description = form.description.trim();
        if (form.targetDate !== (project.targetDate ?? "")) body.targetDate = form.targetDate || null;
        if (form.qaDate !== (project.qaDate ?? "")) body.qaDate = form.qaDate || null;
        if (form.releaseDate !== (project.releaseDate ?? "")) body.releaseDate = form.releaseDate || null;
        if (form.isActive !== project.isActive) body.isActive = form.isActive;
        if (await run(() => api("PATCH", `/projects/${project.id}`, { body }), "프로젝트를 저장했습니다.")) {
          onClose();
          if ("name" in body || "isActive" in body) router.refresh();
        }
      }}
    >
      <Stack gap={5}>
        <TextInput id="pe-name" labelText="이름" maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <TextInput id="pe-goal" labelText="목표" maxLength={500} value={form.goal} onChange={(e) => set({ goal: e.target.value })} />
        <TextInput id="pe-target" type="date" labelText="목표일" value={form.targetDate} onChange={(e) => set({ targetDate: e.target.value })} />
        <TextInput id="pe-qa" type="date" labelText="검증 예정일" value={form.qaDate} onChange={(e) => set({ qaDate: e.target.value })} />
        <TextInput id="pe-release" type="date" labelText="운영 배포 예정일" value={form.releaseDate} onChange={(e) => set({ releaseDate: e.target.value })} />
        <TextArea id="pe-description" labelText="설명" rows={3} maxCount={2000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        <Toggle id="pe-active" labelText="상태" labelA="비활성" labelB="활성" toggled={form.isActive} onToggle={(checked) => set({ isActive: checked })} />
      </Stack>
    </Modal>
  );
}
