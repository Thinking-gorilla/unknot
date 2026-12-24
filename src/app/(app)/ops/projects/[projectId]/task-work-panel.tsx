"use client";

import { Button, InlineNotification, Select, SelectItem, Stack, TextArea, TextInput } from "@carbon/react";
import { useState } from "react";
import { api, ApiFailure, dateTime, failureText } from "@/lib/api";
import { pendingHandoffs, type TaskWork, type WorkInput, type WorkRecord } from "@/lib/task-work";
import { JiraStatus } from "./jira-import";
import { PostEntry } from "./post-entry";
import type { TaskDetail } from "./project";

const labels = {
  attach: "원본 연결", detach: "원본 해제", analysis: "코드 분석", change: "커밋", verify: "코드 검증", review: "PR 리뷰",
  qa: "브라우저 QA", handoff: "인계 요청", decision: "인계 응답", log: "투입시간", solution: "해결 방법",
  sending: "전송 요청", posted: "전송 확인", not_sent: "미전송 확인",
};

function History({ work, task, editable, onChange }: { work: TaskWork; task: TaskDetail; editable: boolean; onChange(task: TaskDetail): void }) {
  const taskId = task.id;
  return <ol className="divide-y divide-(--cds-border-subtle-00)">
    {[...work.events].reverse().map(({ id, author, authorId, createdAt, action, recipient, review, evidence }) => (
      <li key={id} className="space-y-2 py-4 text-sm wrap-anywhere">
        <p className="text-xs text-(--cds-text-secondary)">{dateTime(createdAt)} · {author}</p>
        <strong>{labels[action.kind]}{"repo" in action && " · " + (action.repo ?? "업무 전체")}
          {recipient && " → " + recipient}
          {action.kind === "decision" && (action.accepted ? " · 수락" : " · 반려")}
          {action.kind === "log" && " · " + action.minutes + "분"}
          {action.kind === "verify" && (action.passed ? " · 통과" : " · 실패")}
        </strong>
        {evidence === "self_reported" && <p className="text-xs text-(--cds-text-secondary)">자가 보고 · 실행한 회원의 PC에서 보고한 결과입니다. 서버가 검증하지 않았습니다.</p>}
        {"sha" in action && <p><code>{action.sha.slice(0, 12)}</code></p>}
        {"note" in action && <p className="whitespace-pre-wrap">{action.note}</p>}
        {"url" in action && <p><a className="cds--link" href={action.url} target="_blank" rel="noreferrer">{action.url}</a></p>}
        {action.kind === "posted" && <p>외부 기록 {action.remoteId}</p>}
        {action.kind === "analysis" && action.files.map((file, i) => {
          const [path, line] = file.split(":");
          return <p key={i}><a className="cds--link" href={`https://github.com/${action.repo}/blob/${action.sha}/${path}#L${line}`} target="_blank" rel="noreferrer">{file}</a></p>;
        })}
        {action.kind === "review" && review && <>
          <p><a className="cds--link" href={`https://github.com/${action.repo}/pull/${action.number}`} target="_blank" rel="noreferrer">PR #{action.number}</a>
            {" · "}{review.merged ? "병합" : review.closed ? "닫힘" : "열림"} · {review.approved ? "승인" : "승인 필요"} · {review.checksOk ? "CI 차단 없음" : "CI 확인 필요"}</p>
          <p className="font-mono text-xs">{review.base} → {review.sha}</p>
          {review.reviews.map((r, i) => <p className="whitespace-pre-wrap" key={i}>{r.author} · {r.state} {r.body}</p>)}
        </>}
        {(action.kind === "log" || action.kind === "solution") && work.sources.map(({ url }) =>
          action.kind === "log" && url.includes("github.com/") ? null :
            <div key={url}>
              <PostEntry task={task} entry={id} url={url} editable={editable && (action.kind !== "log" || authorId === work.viewer)} onChange={onChange} />
              <details><summary className="cursor-pointer">전송 명령 · {url.split("/").pop()}</summary>
              <code>unknot work post {taskId} --entry {id} --source {url}</code>
              </details>
            </div>)}
      </li>
    ))}
  </ol>;
}

type Props = {
  task: TaskDetail;
  members: { id: string; name: string }[];
  editable: boolean;
  onChange(task: TaskDetail): void;
};

export function TaskWorkPanel({ task, members, editable, onChange }: Props) {
  const { work } = task;
  const [section, setSection] = useState("sources");
  const [repo, setRepo] = useState(work.repositories[0] ?? "");
  const [handoffRepo, setHandoffRepo] = useState("");
  const [to, setTo] = useState("");
  const [url, setUrl] = useState("");
  const [paths, setPaths] = useState("");
  const [pr, setPr] = useState("");
  const [minutes, setMinutes] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = pendingHandoffs(work.events);
  const total = work.events.reduce((sum, { action }) => sum + (action.kind === "log" ? action.minutes : 0), 0);
  const note = notes[section]?.trim() ?? "";
  const actionPath = "/tasks/" + task.id;
  const recentReviews = new Map<string, WorkRecord>();
  const owners = new Map<string, string>();
  for (const event of work.events) {
    const action = event.action;
    if (action.kind === "review") recentReviews.set(action.repo, event);
    if (action.kind === "decision" && action.accepted) {
      const request = work.events.find((e) => e.id === action.request);
      if (request?.action.kind === "handoff" && request.action.repo) owners.set(request.action.repo, event.author);
    }
  }

  async function send(action: WorkInput | "refresh" | "analyze") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const expectedVersion = task.version;
      let updated: TaskDetail;
      if (action === "refresh") updated = await api<TaskDetail>("GET", actionPath);
      else if (action === "analyze") {
        updated = await api<TaskDetail>("POST", actionPath + "/analysis", { body: { expectedVersion, repo, paths: paths.trim().split("\n").filter(Boolean) } });
      } else {
        updated = await api<TaskDetail>("PATCH", actionPath, { body: { expectedVersion, work: action } });
        setNotes({ ...notes, [section]: "" });
        if (action.kind === "attach") setUrl("");
        if (action.kind === "log") setMinutes("");
      }
      onChange(updated);
    } catch (failure) {
      const code = failure instanceof ApiFailure && failure.fieldCode("url");
      const foreignPull = failure instanceof ApiFailure && failure.fieldCode("number") === "NOT_ALLOWED";
      setError(foreignPull ? `이 작업의 브랜치(unknot/${task.id})에서 연 PR만 기록할 수 있습니다.` : code === "DUPLICATE" ? "이미 연결한 원본입니다." : code ? "Jira 또는 GitHub 이슈 주소를 확인하세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  const noteInput = (label: string) => <TextArea id="work-note" rows={3} labelText={label} value={notes[section] ?? ""}
    onChange={(e) => setNotes({ ...notes, [section]: e.target.value })} />;
  const repoOptions = work.repositories.map((name) => <SelectItem key={name} value={name} text={name} />);
  return <Stack gap={4}>
    <div className="flex items-center justify-between">
      <h3 className="text-base font-semibold">작업 기록 · {total}분</h3>
      <Button kind="ghost" size="sm" disabled={busy} onClick={() => void send("refresh")}>새로고침</Button>
    </div>
    {work.missing.length > 0 && <div className="bg-app-surface-muted p-4 text-sm">
      <strong>완료 전 필요한 항목</strong>
      {work.missing.map((gap) => <p key={gap}>{gap}</p>)}
    </div>}
    {[...owners].map(([name, person]) => <p key={name}>{name} 담당 · {person}</p>)}
    <JiraStatus task={task} sources={work.sources} editable={editable} onChange={onChange} />
    {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" />}
    {editable && <fieldset disabled={busy}>
      <Stack gap={4}>
        <Select id="work-section" labelText="작업 선택" value={section} onChange={(e) => { setError(""); setSection(e.target.value); }}>
          <SelectItem value="sources" text="Jira·GitHub 원본 묶기" />
          <SelectItem value="analysis" text="AI 코드 분석" />
          <SelectItem value="review" text="개발·리뷰·브라우저 QA" />
          <SelectItem value="handoff" text={`인계 요청·응답 (${pending.length})`} />
          <SelectItem value="log" text="투입시간" />
          <SelectItem value="solution" text="해결 방법" />
        </Select>
          {section === "sources" && work.sources.map((item) => <div key={item.url} className="flex items-center justify-between gap-3">
            <a className="cds--link min-w-0 wrap-anywhere" href={item.url} target="_blank" rel="noreferrer">{item.url.replace("https://", "")}<br />{item.title}</a>
            <Button size="sm" kind="ghost" onClick={() => void send({ kind: "detach", url: item.url })}>연결 해제</Button>
          </div>)}
        {section === "sources" && <>
          <TextInput id="work-url" labelText="원본 이슈 주소" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button size="sm" disabled={!url.trim()} onClick={() => void send({ kind: "attach", url: url.trim(), title: task.title.slice(0, 200) })}>이 작업에 연결</Button>
        </>}
        {["analysis", "review"].includes(section) && (work.repositories.length ?
          <Select id="work-repo" labelText="저장소" value={repo} onChange={(e) => setRepo(e.target.value)}>{repoOptions}</Select>
          : <p>프로젝트에서 GitHub 저장소를 먼저 연결하세요.</p>)}
        {section === "analysis" && repo && <>
          <TextArea id="work-paths" labelText="기본 브랜치의 파일 경로" helperText="한 줄에 한 파일씩 최대 3개. 선택한 파일과 작업 설명을 설정된 AI로 보냅니다."
            value={paths} onChange={(e) => setPaths(e.target.value)} />
          <Button size="sm" disabled={!paths.trim() || busy} onClick={() => void send("analyze")}>{busy ? "분석 중…" : "코드 분석"}</Button>
        </>}
        {section === "review" && repo && <>
          <TextInput id="work-pr" labelText="PR 번호" value={pr} onChange={(e) => setPr(e.target.value)} />
          <Button size="sm" disabled={!/^[1-9]\d*$/.test(pr)} onClick={() => void send({ kind: "review", repo, number: Number(pr) })}>리뷰 가져오기</Button>
          {[...recentReviews.values()].map(({ action }) => action.kind === "review" &&
            <Button key={action.repo} size="sm" kind="ghost" onClick={() => void send(action)}>{action.repo} #{action.number} 갱신</Button>)}
        </>}
        {section === "handoff" && <>
          {pending.map(({ id, action, recipient }) => action.kind === "handoff" && <div key={id} className="space-y-2 text-sm">
            <p>{action.repo ?? "업무 전체"} → {recipient} · {action.note}</p>
            {action.to === work.viewer && [true, false].map((accepted) => <Button key={String(accepted)} size="sm"
              disabled={!note} kind={accepted ? "primary" : "secondary"} onClick={() => void send({ kind: "decision", request: id, accepted, note })}>
              {accepted ? "수락" : "반려"}</Button>)}
          </div>)}
          {noteInput("인계 내용 또는 응답 사유")}
          <Select id="work-owner" labelText="인계받을 구성원" value={to} onChange={(e) => setTo(e.target.value)}>
            <SelectItem value="" text="구성원 선택" />
            {members.filter((person) => person.id !== work.viewer).map((person) => <SelectItem key={person.id} value={person.id} text={person.name} />)}
          </Select>
          <Select id="work-scope" labelText="인계 범위" value={handoffRepo} onChange={(e) => setHandoffRepo(e.target.value)}>
            <SelectItem value="" text="업무 전체" />{repoOptions}
          </Select>
          <Button size="sm" disabled={!note || !to} onClick={() => void send({ kind: "handoff", repo: handoffRepo || null, to, note })}>인계 요청</Button>
        </>}
        {section === "log" && <>
          <TextInput id="work-minutes" type="number" labelText="작업 시간(분)" min={1} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          {noteInput("작업 내용")}
          <Button size="sm" disabled={!note || !Number.isInteger(Number(minutes)) || Number(minutes) < 1 || Number(minutes) > 1440} onClick={() => void send({ kind: "log", minutes: Number(minutes), note })}>시간 기록</Button>
        </>}
        {section === "solution" && <>
          {noteInput("원인과 해결 방법")}
          <Button size="sm" disabled={!note} onClick={() => void send({ kind: "solution", note })}>해결 방법 저장</Button>
        </>}
      </Stack>
    </fieldset>}
    <details className="text-sm">
      <summary className="cursor-pointer">로컬 개발·검증 명령</summary>
      <pre className="mt-3 overflow-x-auto bg-app-surface-muted p-4">{`unknot work analyze ${task.id} -- 파일경로
unknot work prepare ${task.id} --output ../fix-${task.id}
cd ../fix-${task.id}
unknot work edit ${task.id} -- 파일경로
unknot work commit ${task.id} --note "수정 내용" -- 파일경로
unknot work verify ${task.id} -- pnpm test
unknot work publish ${task.id} --base main
unknot work qa ${task.id} --plan qa.json`}</pre>
    </details>
    <History work={work} task={task} editable={editable} onChange={onChange} />
  </Stack>;
}
