"use client";

import {
  Button, Checkbox, ContentSwitcher, InlineNotification, Modal, ProgressBar, ProgressIndicator, ProgressStep, Select, SelectItem, SkeletonText, Stack, Switch, Tag, TextArea, TextInput, Toggle,
} from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ReasonModal } from "@/components/ticket-detail";
import {
  api, ApiFailure, CONFLICT_TEXT, dateTime, failureText, fieldText, isConflict, newKey, STAGE_NAMES, STATUS_NAMES, STATUS_TAGS, TASK_STATUS_NAMES,
} from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { ClearReleaseModal, DeploymentHistory, GithubSettings, ReleaseModal, ReleaseText, type CycleRelease } from "./deployments";
import { Gantt } from "./gantt";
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
};
type ProjectView = {
  id: string;
  name: string;
  description: string | null;
  goal: string | null;
  targetDate: string | null;
  isActive: boolean;
  version: number;
  members: { id: string; name: string; role: "owner" | "member" }[];
  repository: { id: string; fullName: string; usable: boolean } | null;
  githubProjectId: string | null;
  issueImport: { mode: string; value: string | null };
  canWrite: boolean;
  canManage: boolean;
  cycle: Cycle | null;
  pastCycles: { id: string; number: number; completedAt: string | null }[];
  counts: { tasks: Record<string, number>; openTickets: number; backlogTickets: number; backlogTasks: number };
};
type Task = {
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
};
type TaskDetail = Task & { tickets: { id: string; number: string; title: string; status: string }[] };

const STAGES = ["planning", "development", "qa", "release", "notice", "done"];
const VIEWS = ["board", "gantt", "deployments"] as const;
const STATUSES = ["todo", "in_progress", "done"];
type Note = { kind: "success" | "error" | "warning"; text: string };

const failureLine = (error: unknown) => {
  const fields = error instanceof ApiFailure ? [...new Set(error.fields.map((field) => fieldText(field.code)).filter(Boolean))] : [];
  return `${failureText(error)}${fields.length ? ` (${fields.join(" ")})` : ""}`;
};

/** SCR-22 프로젝트 개요 · SCR-23 작업 보드. 바꾸는 버튼은 canWrite(구성원)·canManage(담당자) 일 때만 보인다. */
export function Project({ projectId, isAdmin, initialTask }: { projectId: string; isAdmin: boolean; initialTask?: string }) {
  const [project, setProject] = useState<ProjectView | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [dialog, setDialog] = useState<null | "scope" | "confirm" | "complete" | "edit" | "members" | "repository" | "release" | "clear_release">(null);
  const [taskEdit, setTaskEdit] = useState<Task | "new" | null>(null);
  const [view, setView] = useState<"board" | "gantt" | "deployments">("board");
  // 주소의 ?task= 로 들어오면(문제 상세의 재발 방지 작업 등) 처음 읽은 뒤 그 작업을 연다.
  const pendingTask = useRef(initialTask);

  const reload = useCallback(
    () =>
      Promise.all([api<ProjectView>("GET", `/projects/${projectId}`), api<{ items: Task[] }>("GET", `/projects/${projectId}/tasks`)]).then(
        ([view, list]) => {
          setProject(view);
          setTasks(list.items);
          const wanted = pendingTask.current ? list.items.find((task) => task.id === pendingTask.current) : undefined;
          pendingTask.current = undefined;
          if (wanted) setTaskEdit(wanted);
        },
        setError,
      ),
    [projectId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  /** 바꾸고 다시 읽는다. 충돌이면 최신 내용을 읽고 알린다. */
  const run = useCallback(
    async (action: () => Promise<unknown>, done: string | ((result: unknown) => string)) => {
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
  const current = tasks.filter((task) => cycle && task.cycleId === cycle.id);
  const backlog = tasks.filter((task) => !task.cycleId);
  const owners = project.members.filter((m) => m.role === "owner");
  const canAddTask = project.canWrite && project.isActive;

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
            <Button kind="ghost" size="md" onClick={() => setDialog("repository")}>
              저장소 설정
            </Button>
          </div>
        ) : null}
      </div>
      {note ? <InlineNotification className="mt-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}

      <div className="mt-6 grid gap-4 md:grid-cols-3">
        <Box title="개요">
          <dl className="text-sm">
            <Fact label="목표일" value={project.targetDate ?? "—"} />
            <Fact label="담당자" value={owners.map((m) => m.name).join(", ") || "—"} />
            <Fact label="구성원" value={project.members.filter((m) => m.role === "member").map((m) => m.name).join(", ") || "—"} />
            <Fact label="GitHub 저장소" value={project.repository ? <span className="break-all font-mono">{project.repository.fullName}</span> : "연결 안 함"} />
          </dl>
          {project.repository && !project.repository.usable ? (
            <p className="mt-1 text-xs text-[#a2191f]">이 저장소는 지금 쓸 수 없습니다(사용 허용 해제, 접근 끊김, 설치 중지). 이관하려면 관리자가 GitHub 설정을 확인하거나 다른 저장소를 고르세요.</p>
          ) : null}
          {project.description ? <p className="mt-2 whitespace-pre-wrap break-words text-sm text-[#393939]">{project.description}</p> : null}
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

      <GithubSettings key={project.version} project={project} run={run} />

      {cycle ? <CycleSection project={project} cycle={cycle} onAction={setDialog} /> : null}

      <div className="mt-10 flex flex-wrap items-center justify-between gap-3">
        <ContentSwitcher
          className="w-96"
          size="md"
          selectedIndex={VIEWS.indexOf(view)}
          onChange={({ name }) => setView(VIEWS.includes(name as (typeof VIEWS)[number]) ? (name as (typeof VIEWS)[number]) : "board")}
        >
          <Switch name="board" text="작업 보드" />
          <Switch name="gantt" text="간트" />
          <Switch name="deployments" text="배포 이력" />
        </ContentSwitcher>
        {canAddTask ? (
          <Button size="md" onClick={() => setTaskEdit("new")}>
            새 작업
          </Button>
        ) : null}
      </div>

      {view === "gantt" ? (
        <section className="mt-6">
          <h2 className="mb-1 text-lg font-semibold">일정</h2>
          <p className="mb-3 text-sm text-[#525252]">주기와 백로그를 가리지 않고 이 프로젝트의 작업을 시작일·마감일로 그립니다. 날짜가 하나만 있으면 그 날 하루로 그립니다.</p>
          <Gantt projectId={project.id} canWrite={project.canWrite} onChanged={() => void reload()} />
        </section>
      ) : null}

      {view === "deployments" ? (
        <section className="mt-6">
          <h2 className="mb-1 text-lg font-semibold">배포 이력</h2>
          <DeploymentHistory projectId={project.id} repository={project.repository} />
        </section>
      ) : null}

      {view === "board" ? (
        <>
          <section className="mt-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{cycle ? `주기 ${cycle.number} 작업` : "작업"}</h2>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              {STATUSES.map((status) => {
                const column = current.filter((task) => task.status === status);
                return (
                  <div key={status} className="bg-[#f4f4f4] p-3">
                    <h3 className="mb-2 text-sm font-semibold">
                      {TASK_STATUS_NAMES[status]} <span className="font-normal text-[#525252]">{column.length}</span>
                    </h3>
                    <ul className="flex flex-col gap-2">
                      {column.map((task) => (
                        <TaskCard key={task.id} task={task} canWrite={project.canWrite} onOpen={() => setTaskEdit(task)} onStatus={(next) => run(() => api("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: task.version, status: next } }), `"${task.title}"을 ${TASK_STATUS_NAMES[next]}(으)로 옮겼습니다.`)} />
                      ))}
                    </ul>
                    {column.length === 0 ? <p className="py-4 text-center text-xs text-[#6f6f6f]">없음</p> : null}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="mt-10">
            <h2 className="mb-1 text-lg font-semibold">백로그</h2>
            <p className="mb-3 text-sm text-[#525252]">아직 주기에 넣지 않은 작업입니다. 작업을 열어 주기로 옮길 수 있습니다.</p>
            {backlog.length ? (
              <ul className="grid gap-2 md:grid-cols-2">
                {backlog.map((task) => (
                  <TaskCard key={task.id} task={task} canWrite={project.canWrite} onOpen={() => setTaskEdit(task)} onStatus={(next) => run(() => api("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: task.version, status: next } }), `"${task.title}"을 ${TASK_STATUS_NAMES[next]}(으)로 옮겼습니다.`)} />
                ))}
              </ul>
            ) : (
              <p className="bg-[#f4f4f4] px-4 py-4 text-center text-sm text-[#525252]">백로그가 비어 있습니다.</p>
            )}
          </section>
        </>
      ) : null}

      {project.pastCycles.length ? (
        <section className="mt-10">
          <h2 className="mb-3 text-lg font-semibold">지난 주기</h2>
          <ul className="text-sm">
            {project.pastCycles.map((past) => (
              <li key={past.id} className="flex flex-wrap gap-3 border-b border-[#e0e0e0] py-2">
                <span className="font-semibold">주기 {past.number}</span>
                <span className="text-[#525252]">완료 {dateTime(past.completedAt)}</span>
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
      {cycle && dialog === "release" ? (
        <ReleaseModal
          projectId={project.id}
          cycleNumber={cycle.number}
          current={cycle.release?.deployment.id ?? null}
          referenceOnly={cycle.checks.codeTickets > 0}
          onClose={() => setDialog(null)}
          onSubmit={(deploymentId) => run(() => api("PUT", `/projects/${project.id}/cycles/${cycle.id}/release`, { body: { deploymentId } }), `주기 ${cycle.number}의 운영 반영 근거를 지정했습니다.`)}
        />
      ) : null}
      {cycle && dialog === "clear_release" ? (
        <ClearReleaseModal
          cycleNumber={cycle.number}
          onClose={() => setDialog(null)}
          onSubmit={() => run(() => api("DELETE", `/projects/${project.id}/cycles/${cycle.id}/release`), `주기 ${cycle.number}의 운영 반영 근거 지정을 풀었습니다.`)}
        />
      ) : null}
      {dialog === "edit" ? <ProjectEdit project={project} onClose={() => setDialog(null)} run={run} /> : null}
      {dialog === "members" ? <MembersEdit project={project} onClose={() => setDialog(null)} run={run} /> : null}
      {dialog === "repository" ? <RepositoryEdit project={project} onClose={() => setDialog(null)} run={run} /> : null}
      {taskEdit ? <TaskModal project={project} isAdmin={isAdmin} task={taskEdit === "new" ? null : taskEdit} onClose={() => setTaskEdit(null)} onSaved={reload} /> : null}
    </article>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border border-[#e0e0e0] p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1">
      <dt className="text-[#525252]">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

// ── 주기 단계 ───────────────────────────────────────────────────

function CycleSection({ project, cycle, onAction }: { project: ProjectView; cycle: Cycle; onAction(dialog: "scope" | "confirm" | "complete" | "release" | "clear_release"): void }) {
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
        : project.repository
          ? cycle.release
            ? ""
            : "코드 변경 티켓이 없어 저장소의 운영 배포 하나를 근거로 지정해야 넘어갑니다."
          : (evidence("release") ?? "코드 변경이 없어 근거 기록으로 확인합니다."),
      extra: project.repository ? <ReleaseRow project={project} cycle={cycle} onAction={onAction} /> : undefined,
    },
    { stage: "notice", text: tickets.total ? `연결된 티켓 ${tickets.closed}/${tickets.total} 종료` : (evidence("notice") ?? "연결된 티켓이 없어 근거 기록으로 확인합니다.") },
  ];
  return (
    <section className="mt-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          주기 {cycle.number} · 지금 단계 <span className="text-[#0f62fe]">{STAGE_NAMES[cycle.stage]}</span>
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
            <li key={row.stage} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e0e0e0] py-2">
              <span className="flex min-w-0 flex-1">
                <span className="mr-2 inline-block w-20 shrink-0 font-semibold">{STAGE_NAMES[row.stage]}</span>
                <span className="min-w-0 flex-1">
                  {row.text ? (
                    <span className={i < index ? "text-[#24a148]" : i === index ? "" : "text-[#6f6f6f]"}>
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
      <p className="mt-2 text-xs text-[#6f6f6f]">단계는 매번 다시 계산합니다. 작업을 되돌리거나 티켓이 다시 열리면 가장 이른 미충족 단계로 돌아갑니다.</p>
    </section>
  );
}

/**
 * 저장소가 있는 프로젝트의 운영 반영 근거(F-24, 코드·상태 정의서 15.5). 수동 근거 기록 대신 운영 배포 하나를 지정한다.
 * 코드 변경 티켓이 있는 주기에서는 참고 기록이다.
 */
function ReleaseRow({ project, cycle, onAction }: { project: ProjectView; cycle: Cycle; onAction(dialog: "release" | "clear_release"): void }) {
  const release = cycle.release;
  const editable = project.canWrite && cycle.status === "open";
  const referenceOnly = cycle.checks.codeTickets > 0;
  return (
    <div className="mt-1 flex flex-col gap-1">
      {release ? <ReleaseText release={release} /> : referenceOnly ? <span className="text-xs text-[#6f6f6f]">근거로 지정한 운영 배포 없음</span> : null}
      {release && !release.valid ? (
        <span className="text-xs text-[#a2191f]">
          {referenceOnly ? "지정한 배포가 롤백되어 참고 기록도 무효입니다." : "지정한 배포가 롤백되어 근거가 무효입니다. 운영 반영 단계를 채우지 않으니 다시 배포한 기록을 지정하세요."}
        </span>
      ) : null}
      {referenceOnly ? <span className="text-xs text-[#6f6f6f]">코드 변경 티켓이 있는 주기라 배포 지정은 참고 기록입니다. 단계는 티켓마다의 운영 반영 확인으로 판단합니다.</span> : null}
      {editable ? (
        <span className="flex flex-wrap gap-2">
          <Button size="sm" kind="tertiary" onClick={() => onAction("release")}>
            {release ? "다른 배포 지정" : "운영 배포 지정"}
          </Button>
          {release ? (
            <Button size="sm" kind="ghost" onClick={() => onAction("clear_release")}>
              지정 해제
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

// ── 작업 ────────────────────────────────────────────────────────

function TaskCard({ task, canWrite, onOpen, onStatus }: { task: Task; canWrite: boolean; onOpen(): void; onStatus(status: string): Promise<boolean> }) {
  const locked = issueLocked(task.github);
  return (
    <li className="bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.15)]">
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="cds--link text-left text-sm font-semibold" onClick={onOpen}>
          {task.title}
        </button>
        <IssueBadge github={task.github} />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-[#525252]">
        <span>{task.assignee?.name ?? "담당자 없음"}</span>
        {task.dueDate ? <span>마감 {task.dueDate}</span> : null}
        {task.ticketCount ? <span>티켓 {task.ticketCount}건</span> : null}
      </div>
      <ProgressBar className="mt-2" size="small" label={`진척률 ${task.progress}%`} hideLabel value={task.progress} max={100} />
      {canWrite ? (
        <Select id={`task-status-${task.id}`} className="mt-2" size="sm" labelText="상태" hideLabel value={task.status} onChange={(e) => void onStatus(e.target.value)}>
          {STATUSES.map((status) => (
            <SelectItem key={status} value={status} text={TASK_STATUS_NAMES[status]} disabled={status === "done" && locked && task.status !== "done"} />
          ))}
        </Select>
      ) : null}
      {locked && canWrite && task.status !== "done" ? <p className="mt-1 text-xs text-[#6f6f6f]">GitHub 이슈를 닫으면 완료됩니다.</p> : null}
    </li>
  );
}

type TaskForm = { title: string; description: string; assigneeId: string; startDate: string; dueDate: string; status: string; progress: string; cycleId: string };

function TaskModal({ project, isAdmin, task, onClose, onSaved }: { project: ProjectView; isAdmin: boolean; task: Task | null; onClose(): void; onSaved(): Promise<void> }) {
  const { staff } = useTicketOptions();
  const initial: TaskForm = {
    title: task?.title ?? "",
    description: task?.description ?? "",
    assigneeId: task?.assignee?.id ?? "",
    startDate: task?.startDate ?? "",
    dueDate: task?.dueDate ?? "",
    status: task?.status ?? "todo",
    progress: String(task?.progress ?? 0),
    cycleId: task ? (task.cycleId ?? "") : (project.cycle?.id ?? ""),
  };
  const [form, setForm] = useState(initial);
  const [version, setVersion] = useState(task?.version ?? 0);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef("");
  const set = (patch: Partial<TaskForm>) => setForm((current) => ({ ...current, ...patch }));
  const editable = project.canWrite;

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
      await onSaved();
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
      primaryButtonText={editable ? (task ? "저장" : "등록") : "닫기"}
      secondaryButtonText={editable ? "취소" : undefined}
      primaryButtonDisabled={editable && (busy || !form.title.trim() || !progressOk || !datesOk)}
      onRequestClose={onClose}
      onRequestSubmit={() => (editable ? void save() : onClose())}
    >
      <Stack gap={5}>
        {error ? <InlineNotification kind={error.kind} lowContrast hideCloseButton title={error.text} role="alert" /> : null}
        {locked ? (
          <InlineNotification
            kind="info"
            lowContrast
            hideCloseButton
            title="GitHub 이슈와 연결된 작업입니다."
            subtitle="제목과 완료는 GitHub 이슈를 따릅니다. 제목을 바꾸거나 완료하려면 GitHub에서 이슈를 고치거나 닫으세요. 상태(할 일·진행 중), 일정, 진척률, 주기, 담당자는 여기서 바꿀 수 있습니다."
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
          <TextInput id="task-start" type="date" labelText="시작일" readOnly={!editable} value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />
          <TextInput id="task-due" type="date" labelText="마감일" readOnly={!editable} value={form.dueDate} invalid={!datesOk} invalidText="시작일보다 앞설 수 없습니다." onChange={(e) => set({ dueDate: e.target.value })} />
          <Select id="task-status" labelText="상태" disabled={!editable} value={form.status} onChange={(e) => set({ status: e.target.value })}>
            {STATUSES.map((status) => (
              <SelectItem key={status} value={status} text={TASK_STATUS_NAMES[status]} disabled={status === "done" && locked && initial.status !== "done"} />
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
            repository={project.repository}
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
                    <span className="font-mono text-xs text-[#525252]">{ticket.number}</span>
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
              <p className="text-sm text-[#525252]">{detail ? "연결된 티켓이 없습니다. 티켓 상세의 분류·배정에서 이 작업을 고르면 연결됩니다." : "불러오는 중…"}</p>
            )}
          </div>
        ) : null}
      </Stack>
    </Modal>
  );
}

// ── 프로젝트 편집 ───────────────────────────────────────────────

type Run = (action: () => Promise<unknown>, done: string) => Promise<boolean>;

function ProjectEdit({ project, onClose, run }: { project: ProjectView; onClose(): void; run: Run }) {
  const [form, setForm] = useState({ name: project.name, goal: project.goal ?? "", targetDate: project.targetDate ?? "", description: project.description ?? "", isActive: project.isActive });
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  return (
    <Modal
      open
      modalHeading="프로젝트 편집"
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={!form.name.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        const body: Record<string, unknown> = { expectedVersion: project.version };
        if (form.name.trim() !== project.name) body.name = form.name.trim();
        if (form.goal.trim() !== (project.goal ?? "")) body.goal = form.goal.trim();
        if (form.description.trim() !== (project.description ?? "")) body.description = form.description.trim();
        if (form.targetDate !== (project.targetDate ?? "")) body.targetDate = form.targetDate || null;
        if (form.isActive !== project.isActive) body.isActive = form.isActive;
        if (await run(() => api("PATCH", `/projects/${project.id}`, { body }), "프로젝트를 저장했습니다.")) onClose();
      }}
    >
      <Stack gap={5}>
        <TextInput id="pe-name" labelText="이름" maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <TextInput id="pe-goal" labelText="목표" maxLength={500} value={form.goal} onChange={(e) => set({ goal: e.target.value })} />
        <TextInput id="pe-target" type="date" labelText="목표일" value={form.targetDate} onChange={(e) => set({ targetDate: e.target.value })} />
        <TextArea id="pe-description" labelText="설명" rows={3} maxCount={2000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        <Toggle id="pe-active" labelText="상태" labelA="비활성" labelB="활성" toggled={form.isActive} onToggle={(checked) => set({ isActive: checked })} />
      </Stack>
    </Modal>
  );
}

function MembersEdit({ project, onClose, run }: { project: ProjectView; onClose(): void; run: Run }) {
  const { staff } = useTicketOptions();
  const [members, setMembers] = useState<Record<string, "owner" | "member">>(Object.fromEntries(project.members.map((m) => [m.id, m.role])));
  // 지금 구성원은 선택지에 없어도(비활성 등) 목록에 남긴다.
  const people = [...staff.people, ...project.members.filter((m) => !staff.people.some((p) => p.id === m.id)).map((m) => ({ id: m.id, name: m.name, role: "" }))];
  const hasOwner = Object.values(members).includes("owner");
  return (
    <Modal
      open
      modalHeading="구성원 편집"
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={!hasOwner}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        const body = { members: Object.entries(members).map(([userId, role]) => ({ userId, role })) };
        if (await run(() => api("PUT", `/projects/${project.id}/members`, { body }), "구성원을 저장했습니다.")) onClose();
      }}
    >
      <Stack gap={4}>
        <p className="text-sm">구성원은 작업과 티켓 연결, 주기 단계를 바꿀 수 있습니다. 담당자는 프로젝트 설정과 구성원, 주기 완료까지 할 수 있습니다. 담당자가 한 명 이상 있어야 합니다.</p>
        {!hasOwner ? <InlineNotification kind="warning" lowContrast hideCloseButton title="담당자를 한 명 이상 정해 주세요." /> : null}
        <ul>
          {people.map((person) => {
            const role = members[person.id];
            return (
              <li key={person.id} className="flex items-center justify-between gap-3 border-b border-[#e0e0e0] py-1">
                <Checkbox
                  id={`member-${person.id}`}
                  labelText={person.name}
                  checked={!!role}
                  onChange={(_event, { checked }) =>
                    setMembers((current) => {
                      const next = { ...current };
                      if (checked) next[person.id] = "member";
                      else delete next[person.id];
                      return next;
                    })
                  }
                />
                {role ? (
                  <div className="w-36">
                    <Select id={`member-role-${person.id}`} size="sm" labelText="역할" hideLabel value={role} onChange={(e) => setMembers((current) => ({ ...current, [person.id]: e.target.value as "owner" | "member" }))}>
                      <SelectItem value="owner" text="담당자" />
                      <SelectItem value="member" text="구성원" />
                    </Select>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Stack>
    </Modal>
  );
}

// ── GitHub 저장소 (API 명세 14.3) ───────────────────────────────

type RepositoryOption = { id: string; fullName: string; isPrivate: boolean };

function RepositoryEdit({ project, onClose, run }: { project: ProjectView; onClose(): void; run(action: () => Promise<unknown>, done: string): Promise<boolean> }) {
  const [options, setOptions] = useState<RepositoryOption[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [choice, setChoice] = useState(project.repository?.id ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ items: RepositoryOption[] }>("GET", "/projects/repository-options").then(
      (page) => setOptions(page.items),
      (failure) => setLoadError(failureText(failure)),
    );
  }, []);
  // 지금 저장소가 선택지에 없으면(허용 해제 등) 그대로 보여 준다. 다시 고를 수는 없다.
  const current = project.repository && !options?.some((o) => o.id === project.repository!.id) ? project.repository : null;
  const changed = choice !== (project.repository?.id ?? "");
  return (
    <Modal
      open
      modalHeading="GitHub 저장소"
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !changed || !options || (!!current && choice === current.id)}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const ok = await run(() => api("PUT", `/projects/${project.id}/repository`, { body: { repositoryId: choice || null } }), choice ? "저장소를 연결했습니다." : "저장소 연결을 뺐습니다.");
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <Stack gap={5}>
        <p className="text-sm">이 프로젝트의 티켓을 GitHub 이슈로 이관할 저장소입니다. 관리자가 운영 설정의 GitHub 탭에서 사용을 허용한 저장소만 고를 수 있습니다.</p>
        {loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null}
        {options && options.length === 0 ? (
          <InlineNotification kind="info" lowContrast hideCloseButton title="고를 수 있는 저장소가 없습니다." subtitle="관리자가 GitHub App을 연결하고 사용할 저장소를 허용해야 합니다." />
        ) : null}
        {options ? (
          <Select id="project-repository" labelText="저장소" value={choice} onChange={(e) => setChoice(e.target.value)}>
            <SelectItem value="" text="연결 안 함" />
            {current ? <SelectItem value={current.id} text={`${current.fullName} (지금 쓸 수 없음)`} disabled /> : null}
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id} text={`${option.fullName}${option.isPrivate ? " · 비공개" : " · 공개"}`} />
            ))}
          </Select>
        ) : !loadError ? (
          <SkeletonText />
        ) : null}
      </Stack>
    </Modal>
  );
}
