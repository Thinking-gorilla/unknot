"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { Button, InlineNotification, Search, Select, SelectItem, SkeletonText, Tag } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, duration, failureText, minutesText, PRIORITY_NAMES, STATUS_NAMES, TASK_STATUS_NAMES, today } from "@/lib/api";
import type { ProjectMilestone } from "@/lib/project-workspace";
import { csvBody } from "@/lib/csv";
import type { ProjectDevelopment, ProjectTickets } from "@/server/services/project-workspace";
import type { Task } from "./project";

export function useProjectWorkspace<T>(path: string | null) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let active = true;
    api<T>("GET", path).then((data) => {
      if (active) setResult({ path, data });
    }, (error) => {
      if (active) setResult({ path, error: failureText(error) });
    });
    return () => { active = false; };
  }, [path]);
  return result?.path === path ? result : null;
}

export function ProjectWorkList({ tickets, tasks, onOpenTask }: { tickets: ProjectTickets["items"]; tasks: Task[]; onOpenTask(task: Task): void }) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState("");
  const [person, setPerson] = useState("");
  const [sort, setSort] = useState("title");
  const rows = [
    ...tickets.map((ticket) => ({
      id: ticket.id, title: ticket.title, label: ticket.number, type: "ticket", status: ticket.status,
      priority: PRIORITY_NAMES[ticket.priority] ?? ticket.priority, assignee: ticket.assignee?.name ?? "", assigneeId: ticket.assignee?.id,
      date: ticket.createdAt?.slice(0, 10) ?? "", estimated: ticket.estimatedMinutes, minutes: ticket.minutes, elapsed: ticket.elapsedSeconds,
      task: null,
    })),
    ...tasks.map((task) => ({
      id: task.id, title: task.title, label: "작업", type: "task", status: task.status, priority: "", assignee: task.assignee?.name ?? "",
      assigneeId: task.assignee?.id, date: task.dueDate ?? "", estimated: null, minutes: null, elapsed: null, task,
    })),
  ];
  const people = new Map(rows.flatMap((row) => row.assigneeId ? [[row.assigneeId, row.assignee] as const] : []));
  const states = new Map(rows.filter((row) => kind === "all" || kind === row.type).map((row) => [row.status, row.task ? TASK_STATUS_NAMES[row.status] : STATUS_NAMES[row.status]]));
  const filtered = rows.filter((row) => (kind === "all" || row.type === kind) && (!status || row.status === status)
    && (!person || (row.assigneeId ?? "none") === person)
    && (row.label + " " + row.title).toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => {
    if (sort === "work") return (b.minutes ?? -1) - (a.minutes ?? -1);
    if (sort === "date") return (a.date || "9999").localeCompare(b.date || "9999");
    return a.title.localeCompare(b.title, "ko");
  });
  const headers = ["번호·유형", "제목", "상태", "우선순위", "담당자", "접수·마감일", "예상 투입", "실제 투입", "처리 기간"];
  function download() {
    const data = filtered.map((row) => [row.label, row.title, row.task ? TASK_STATUS_NAMES[row.status] : STATUS_NAMES[row.status],
      row.priority, row.assignee, row.date, row.estimated, row.minutes, row.elapsed === null ? null : duration(row.elapsed)]);
    const url = URL.createObjectURL(new Blob([csvBody([headers.map((title, i) => i === 6 || i === 7 ? title + " (분)" : title), ...data])], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "project-work.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  return <section aria-label="프로젝트 목록" className="mt-6">
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <Search id="workspace-search" labelText="제목 또는 번호 검색" placeholder="제목 또는 번호" size="md" value={search} onChange={(event) => setSearch(event.target.value)} className="max-w-xs" />
      <Select id="workspace-kind" labelText="유형" size="md" value={kind} onChange={(event) => { setKind(event.target.value); setStatus(""); }}>
        <SelectItem value="all" text="전체" /><SelectItem value="ticket" text="티켓" /><SelectItem value="task" text="작업" />
      </Select>
      <Select id="workspace-status" labelText="상태" size="md" value={status} onChange={(event) => setStatus(event.target.value)}>
        <SelectItem value="" text="전체" />{[...states].map(([value, name]) => <SelectItem key={value} value={value} text={name ?? value} />)}
      </Select>
      <Select id="workspace-person" labelText="담당자" size="md" value={person} onChange={(event) => setPerson(event.target.value)}>
        <SelectItem value="" text="전체" /><SelectItem value="none" text="미지정" />
        {[...people].map(([id, name]) => <SelectItem key={id} value={id} text={name} />)}
      </Select>
      <Select id="workspace-sort" labelText="정렬" size="md" value={sort} onChange={(event) => setSort(event.target.value)}>
        <SelectItem value="title" text="제목" /><SelectItem value="date" text="접수·마감일 순" /><SelectItem value="work" text="실투입 많은 순" />
      </Select>
      <Button kind="tertiary" size="md" disabled={!filtered.length} onClick={download}>CSV 내려받기</Button>
    </div>
    {filtered.length ? <ScrollableRegion label="프로젝트 작업 목록 가로 스크롤"><table className="w-full text-left text-sm">
      <thead className="bg-app-surface-muted"><tr>{headers.map((header) => <th key={header} scope="col" className="whitespace-nowrap p-2 font-semibold">{header}</th>)}</tr></thead>
      <tbody className="divide-y divide-app-border">{filtered.map((row) => <tr key={row.id}>
        <td className="whitespace-nowrap p-2">{row.label}</td>
        <td className="min-w-40 p-2">{row.task
          ? <button className="cds--link text-left" type="button" onClick={() => onOpenTask(row.task!)}>{row.title}</button>
          : <Link className="cds--link" href={"/ops/tickets/" + row.id}>{row.title}</Link>}</td>
        <td className="whitespace-nowrap p-2">{row.task ? TASK_STATUS_NAMES[row.status] : STATUS_NAMES[row.status]}</td>
        <td className="p-2">{row.priority || "—"}</td><td className="p-2">{row.assignee || "—"}</td>
        <td className="whitespace-nowrap p-2">{row.date || "—"}</td>
        <td className="whitespace-nowrap p-2">{row.estimated ? minutesText(row.estimated) : "—"}</td>
        <td className="whitespace-nowrap p-2">{row.minutes ? minutesText(row.minutes) : "—"}</td>
        <td className="whitespace-nowrap p-2">{duration(row.elapsed)}</td>
      </tr>)}</tbody>
    </table></ScrollableRegion> : <p className="p-3 text-sm">조건에 맞는 티켓이나 작업이 없습니다.</p>}
  </section>;
}

const DAY_MS = 86_400_000;
const dateOf = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const weekdays = ["월", "화", "수", "목", "금", "토", "일"];
const weekday = (timestamp: number) => (new Date(timestamp).getUTCDay() + 6) % 7;

export function ProjectCalendar({ tasks, milestones, onOpenTask }: {
  tasks: Task[]; milestones: ProjectMilestone[]; onOpenTask(task: Task): void;
}) {
  const [anchor, setAnchor] = useState(today);
  const [mode, setMode] = useState("month");
  const reference = Date.parse(anchor);
  const monthStart = Date.parse(anchor.slice(0, 7) + "-01");
  const date = new Date(reference);
  const nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const start = mode === "week" ? reference - weekday(reference) * DAY_MS : monthStart - weekday(monthStart) * DAY_MS;
  const days = mode === "week" ? 7 : Math.ceil((nextMonth - start) / DAY_MS / 7) * 7;
  const byDate = new Map<string, Task[]>();
  for (const task of tasks) {
    for (const day of new Set([task.startDate, task.dueDate])) {
      if (day) byDate.set(day, [...(byDate.get(day) ?? []), task]);
    }
  }

  function move(offset: number) {
    setAnchor(dateOf(mode === "week" ? reference + offset * 7 * DAY_MS : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1)));
  }

  return <section className="mt-6" aria-label="프로젝트 캘린더">
    <div className="mb-4 flex flex-wrap items-end gap-2">
      <h2 aria-live="polite" className="mr-auto text-lg font-semibold">{mode === "month" ? anchor.slice(0, 7) : dateOf(start) + " ~ " + dateOf(start + 6 * DAY_MS)}</h2>
      <Select id="calendar-mode" labelText="표시 기간" size="md" value={mode} onChange={(event) => setMode(event.target.value)}>
        <SelectItem value="month" text="월간" /><SelectItem value="week" text="주간" />
      </Select>
      <Button kind="tertiary" size="md" onClick={() => move(-1)}>이전</Button>
      <Button kind="ghost" size="md" onClick={() => setAnchor(today())}>오늘</Button>
      <Button kind="tertiary" size="md" onClick={() => move(1)}>다음</Button>
    </div>
    <ScrollableRegion label="캘린더 가로 스크롤"><table className="w-full min-w-[42rem] table-fixed text-sm">
      <thead className="bg-app-surface-muted"><tr>{weekdays.map((day) => <th key={day} scope="col" className="p-2 text-left font-semibold">{day}</th>)}</tr></thead>
      <tbody>{Array.from({ length: days / 7 }, (_, week) => <tr key={week}>
        {Array.from({ length: 7 }, (_, column) => {
          const day = dateOf(start + (week * 7 + column) * DAY_MS);
          const outside = mode === "month" && !day.startsWith(anchor.slice(0, 7));
          return <td key={day} className={"h-24 border border-app-border p-2 align-top " + (outside ? "bg-app-surface-muted" : "")}>
            <time dateTime={day} aria-current={day === today() ? "date" : undefined} className={day === today() ? "font-bold" : undefined}>{Number(day.slice(-2))}</time>
            <ul className="mt-1 space-y-1 text-xs">
              {milestones.filter((item) => item.date === day).map((item) => <li key={item.label}><Link className="cds--link" href={"?tab=" + item.tab}>{item.label}</Link></li>)}
              {(byDate.get(day) ?? []).map((task) => <li key={task.id}><button className="cds--link break-words text-left" type="button" onClick={() => onOpenTask(task)}>{task.dueDate === day ? "마감 · " : "시작 · "}{task.title}</button></li>)}
            </ul>
          </td>;
        })}
      </tr>)}</tbody>
    </table></ScrollableRegion>
  </section>;
}

function safeGitHubLink(url: string | null) {
  if (!url) return undefined;
  try {
    const link = new URL(url);
    return link.protocol === "https:" && link.hostname === "github.com" ? link.href : undefined;
  } catch {
    return undefined;
  }
}

export function DevelopmentWorkspace({ projectId }: { projectId: string }) {
  const [page, setPage] = useState<string[]>([]);
  const query = page.at(-1);
  const result = useProjectWorkspace<ProjectDevelopment>(`/projects/${projectId}/workspace?view=development${query ? "&after=" + query : ""}`);
  if (!result) return <SkeletonText paragraph lineCount={5} />;
  if (result.error) return <InlineNotification kind="error" title={result.error} lowContrast hideCloseButton />;
  const data = result.data!;
  return <section className="mt-6" aria-label="프로젝트 개발 현황">
    {!data.items.length ? <p className="bg-app-surface-muted p-4 text-sm">GitHub에 이관된 티켓이 없습니다.</p> : null}
    <ul className="space-y-3">{data.items.map((item) => <li key={item.id} className="border border-app-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link className="cds--link text-sm font-semibold" href={"/ops/tickets/" + item.id}>{item.number} · {item.title}</Link>
        <Tag size="sm" type={item.qa ? "green" : "gray"}>{item.qa ? "검증 통과" : "검증 대기"}</Tag>
        <Tag size="sm" type={item.deploy ? "green" : "gray"}>{item.deploy ? "운영 확인 완료" : "운영 확인 대기"}</Tag>
      </div>
      <ul className="mt-2 divide-y divide-app-border">{item.repositories.map((repo) => <li key={repo.id} className="py-2 text-sm">
        <span className="font-semibold">{repo.name}</span>
        {safeGitHubLink(repo.issueUrl) ? <a className="cds--link ml-2" href={safeGitHubLink(repo.issueUrl)}>이슈 #{repo.issueNumber}</a> : <span className="ml-2">{repo.status === "needs_review" ? "이관 확인 필요" : repo.status === "not_created" ? "이관 실패" : "이관 대기"}</span>}
        <ul className="mt-1 space-y-1">{repo.pulls.map((pull) => <li key={pull.number} className="flex flex-wrap items-baseline gap-2">
          {safeGitHubLink(pull.url) ? <a className="cds--link" href={safeGitHubLink(pull.url)}>PR #{pull.number}</a> : <span>PR #{pull.number}</span>}
          <span>{({ open: "열림", closed: "닫힘", merged: "병합됨" })[pull.state]}</span>
          {pull.checks.map((check) => <Tag key={check.name} size="sm" type={check.conclusion === "success" ? "green" : check.conclusion === "failure" ? "red" : "gray"}>
            {check.name} · {check.conclusion === "success" ? "통과" : check.conclusion === "failure" ? "실패" : (check.conclusion ?? "진행 중")}
          </Tag>)}
        </li>)}</ul>
      </li>)}</ul>
    </li>)}</ul>
    <div className="mt-3 flex gap-2">
      {page.length ? <Button size="md" kind="ghost" onClick={() => setPage(page.slice(0, -1))}>이전 페이지</Button> : null}
      {data.next ? <Button size="md" kind="tertiary" onClick={() => setPage([...page, data.next!])}>다음 페이지</Button> : null}
    </div>
  </section>;
}
