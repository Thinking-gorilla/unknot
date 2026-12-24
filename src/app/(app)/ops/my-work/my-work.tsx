"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, failureText } from "@/lib/api";
import { MY_IMPORT_MAX, type MyImportResult, type MyIssues } from "@/lib/my-work";

type MyTask = { id: string; title: string; status: string; dueDate: string | null; github: { status: string } | null; project: { id: string; name: string } };
type Note = { kind: "success" | "warning" | "error"; text: string };
const TASK_TAGS: Record<string, ["blue" | "gray" | "green", string]> = { in_progress: ["blue", "진행 중"], todo: ["gray", "할 일"], done: ["green", "완료"] };
const ISSUE_TAGS = { new: "gray", indeterminate: "blue", done: "green" } as const;
const taskHref = (projectId: string, taskId: string) => `/ops/projects/${projectId}?task=${taskId}&open=agent`;

/** 한쪽 서비스를 읽지 못했을 때의 안내. 다른 쪽 이슈는 그대로 보인다. */
function SourceNotes({ issues }: { issues: MyIssues }) {
  const account = <Link className="cds--link" href="/account#work-accounts">내 계정에서 연결</Link>;
  const lines = [
    issues.jira === "required" ? <>Jira 이슈를 보려면 본인의 Jira 계정이 필요합니다. {account}</> : null,
    issues.jira === "rejected" ? <>Jira가 저장된 내 토큰을 받지 않습니다. {account}</> : null,
    issues.jira === "failed" ? "Jira에서 이슈를 읽지 못했습니다. 잠시 뒤 다시 읽어 주세요." : null,
    issues.github === "required" ? <>GitHub 이슈를 보려면 본인의 GitHub 계정 이름이 필요합니다. {account}</> : null,
    issues.failedRepositories.length ? `GitHub에서 읽지 못한 저장소: ${issues.failedRepositories.join(", ")}` : null,
    issues.jira === "unset" && issues.github === "unset" ? "내가 구성원인 프로젝트에 연결된 Jira 키나 GitHub 저장소가 없습니다. 프로젝트의 연동 탭에서 확인해 주세요." : null,
    issues.truncated ? "Jira 이슈가 많아 최근에 바뀐 200건까지만 봅니다." : null,
  ].filter(Boolean);
  return lines.length ? <ul className="mb-4 space-y-2 bg-app-surface-muted p-4 text-sm">{lines.map((line, i) => <li key={i}>{line}</li>)}</ul> : null;
}

export function MyWork() {
  const [tasks, setTasks] = useState<{ items: MyTask[]; truncated: boolean; openTickets: number } | null>(null);
  const [issues, setIssues] = useState<MyIssues | null>(null);
  const [errors, setErrors] = useState<{ tasks?: string; issues?: string }>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(true);
  const turn = useRef(0);

  const load = useCallback(() => {
    const mine = ++turn.current;
    const live = () => mine === turn.current;
    const own = api<{ items: MyTask[]; truncated: boolean; openTickets: number }>("GET", "/me/work").then(
      (next) => { if (live()) { setTasks(next); setErrors((now) => ({ ...now, tasks: undefined })); } },
      (failure) => { if (live()) setErrors((now) => ({ ...now, tasks: failureText(failure) })); });
    const assigned = api<MyIssues>("GET", "/me/work/issues").then(
      (next) => { if (live()) { setIssues(next); setPicked([]); setErrors((now) => ({ ...now, issues: undefined })); } },
      (failure) => { if (live()) setErrors((now) => ({ ...now, issues: failureText(failure) })); });
    return Promise.all([own, assigned]).then(() => { if (live()) setBusy(false); });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const projectOf = (url: string) => target[url] ?? (issues?.items.find((item) => item.url === url)?.projects.length === 1 ? issues.items.find((item) => item.url === url)!.projects[0].id : "");
  const ready = picked.length > 0 && picked.every(projectOf);
  async function bring() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const { created, skipped, failed } = await api<MyImportResult>("POST", "/me/work/import", { body: { items: picked.map((url) => ({ url, projectId: projectOf(url) })) } });
      const parts = [`${created.length}건을 처리할 작업으로 가져왔습니다.`];
      if (skipped.length) parts.push(`이미 작업이 있는 ${skipped.length}건은 건너뛰었습니다.`);
      if (failed.length) parts.push(`가져오지 못한 이슈: ${failed.map((url) => url.split("/").pop()).join(", ")}`);
      setNote({ kind: failed.length ? "warning" : "success", text: parts.join(" ") });
      await load();
    } catch (failure) {
      setNote({ kind: "error", text: failureText(failure) });
      setBusy(false);
    }
  }

  return (
    <div className="space-y-10">
      {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null}
      {tasks?.openTickets ? <p className="bg-app-surface-muted p-4 text-sm">내가 담당하는 열린 티켓이 {tasks.openTickets}건 있습니다. <Link className="cds--link" href="/ops/tickets?open=true&assignee=me">티켓 보기</Link></p> : null}
      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">새로 배정된 이슈{issues ? ` ${issues.items.length}` : ""}</h2>
          <div className="flex gap-2">
            <Button size="md" kind="ghost" disabled={busy} onClick={() => { setBusy(true); void load(); }}>다시 읽기</Button>
            <Button size="md" disabled={busy || !ready} onClick={() => void bring()}>{picked.length ? `${picked.length}건 가져오기` : "가져오기"}</Button>
          </div>
        </div>
        {errors.issues ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.issues} role="alert" /> : null}
        {issues ? <SourceNotes issues={issues} /> : errors.issues ? null : <SkeletonText paragraph lineCount={4} />}
        {issues?.items.length ? (
          <div className="overflow-x-auto">
            <Table size="md" aria-label="새로 배정된 이슈">
              <TableHead><TableRow>
                <TableHeader className="relative"><span className="sr-only">고르기</span></TableHeader>
                <TableHeader>이슈</TableHeader><TableHeader>상태</TableHeader><TableHeader>가져올 프로젝트</TableHeader>
              </TableRow></TableHead>
              <TableBody>
                {issues.items.map((issue) => {
                  const on = picked.includes(issue.url);
                  return (
                    <TableRow key={issue.url}>
                      <TableCell>{issue.task ? null : <Checkbox id={`pick-${issue.url}`} labelText={`${issue.key} 고르기`} hideLabel checked={on} disabled={busy || (!on && picked.length >= MY_IMPORT_MAX)}
                        onChange={(_, { checked }) => setPicked((now) => (checked ? [...now, issue.url] : now.filter((url) => url !== issue.url)))} />}</TableCell>
                      <TableCell className="wrap-anywhere">
                        <a className="cds--link" href={issue.url} target="_blank" rel="noreferrer">{issue.key}</a>
                        <span className="block">{issue.title}</span>
                      </TableCell>
                      <TableCell><Tag size="sm" type={ISSUE_TAGS[issue.category]}>{issue.status}</Tag></TableCell>
                      <TableCell>
                        {issue.task ? <><Link className="cds--link" href={taskHref(issue.task.projectId, issue.task.id)}>이미 있는 작업 열기</Link><span className="block text-xs text-(--cds-text-secondary)">담당자 {issue.task.assignee ?? "없음"}</span></>
                          : issue.projects.length === 1 ? issue.projects[0].name
                          : <Select id={`project-${issue.url}`} size="sm" labelText={`${issue.key} 프로젝트`} hideLabel value={target[issue.url] ?? ""} onChange={(event) => setTarget((now) => ({ ...now, [issue.url]: event.target.value }))}>
                              <SelectItem value="" text="프로젝트 고르기" />
                              {issue.projects.map((project) => <SelectItem key={project.id} value={project.id} text={project.name} />)}
                            </Select>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : issues && (issues.jira === "ok" || issues.github === "ok") ? <p className="py-6 text-center text-sm text-(--cds-text-secondary)">새로 배정된 이슈가 없습니다.</p> : null}
        {picked.length > 0 && !ready ? <p className="mt-3 text-sm" role="status">여러 프로젝트가 쓰는 이슈는 가져올 프로젝트를 골라 주세요.</p> : null}
      </section>
      <section>
        <h2 className="mb-4 text-lg font-semibold">처리할 작업{tasks ? ` ${tasks.items.length}${tasks.truncated ? "+" : ""}` : ""}</h2>
        {errors.tasks ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.tasks} role="alert" /> : null}
        {!tasks ? (errors.tasks ? null : <SkeletonText paragraph lineCount={4} />) : tasks.items.length ? (
          <div className="overflow-x-auto">
            <Table size="md" aria-label="처리할 작업">
              <TableHead><TableRow><TableHeader>상태</TableHeader><TableHeader>작업</TableHeader><TableHeader>프로젝트</TableHeader><TableHeader>기한</TableHeader></TableRow></TableHead>
              <TableBody>
                {tasks.items.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell className="whitespace-nowrap"><Tag size="sm" type={TASK_TAGS[task.status]?.[0] ?? "gray"}>{TASK_TAGS[task.status]?.[1] ?? task.status}</Tag></TableCell>
                    <TableCell className="wrap-anywhere"><Link className="cds--link" href={taskHref(task.project.id, task.id)}>{task.title}</Link></TableCell>
                    <TableCell>{task.project.name}</TableCell>
                    <TableCell className="whitespace-nowrap">{task.dueDate ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : <p className="py-6 text-center text-sm text-(--cds-text-secondary)">맡은 작업이 없습니다.</p>}
        {tasks?.truncated ? <p className="mt-3 text-sm">500건까지만 보여 줍니다.</p> : null}
      </section>
    </div>
  );
}
