"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, Stack, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { actions, active, canStop, providers, specSchema, stagesFor, validateSpec,
  type Action, type AgentView, type Choice, type Device, type Job, type Spec, type Stage } from "@/lib/agent";
import { api, dateTime, failureText } from "@/lib/api";
import type { TaskWork } from "@/lib/task-work";
import type { TaskDetail } from "./project";

const states = { queued: "PC 응답 대기", running: "실행 중", stopping: "중지 중", success: "완료", failed: "실패", cancelled: "중지됨" };

function JobResult({ job }: { job: Job }) {
  const data = job.report;
  return <div className="space-y-3 text-sm wrap-anywhere">
    <p className="text-xs text-(--cds-text-secondary)">{dateTime(job.createdAt)} · {job.spec.paths.join(", ")}</p>
    {/* 로그는 몇 초마다 통째로 바뀐다. 낭독은 아래 상태 줄만 맡고, 로그는 읽고 싶을 때 읽게 둔다. */}
    {data?.log && <pre className="whitespace-pre-wrap bg-app-surface-muted p-4">{data.log}</pre>}
    {data?.result && <p className="whitespace-pre-wrap">{data.result}</p>}
    {data?.diff && <details><summary className="cursor-pointer">코드 비교 · 최대 15,000자</summary>
      <pre className="mt-2 overflow-auto bg-app-surface-muted p-4">{data.diff}</pre>
    </details>}
  </div>;
}

const foldersPath = (projectId: string) => `/ops/projects/${projectId}?tab=connections#local-folders`;

function Preferences({ device, work, submit, disabled, preview, folders }: {
  folders: string;
  device: Device; work: TaskWork; submit(spec: Spec): void; disabled: boolean; preview?: Job;
}) {
  const key = "unknot.models." + work.viewer + "." + device.repo;
  const [choices, setChoices] = useState<Spec["choices"]>(() => {
    try { return specSchema.shape.choices.parse(JSON.parse(localStorage.getItem(key) ?? "{}")); }
    catch { return {}; }
  });
  const [action, setAction] = useState<Action>("investigate");
  const [paths, setPaths] = useState("");
  const [note, setNote] = useState("");
  const [base, setBase] = useState("main");
  const [includeDiff, setDiff] = useState(false);
  const [warning, setWarning] = useState("");
  // 실행 전 확인. 보내는 내용을 한 줄씩 보여 주고, 확인해야 보낸다.
  const [confirming, setConfirming] = useState<{ spec: Spec; lines: string[] } | null>(null);
  const stages = stagesFor(action);
  const diffable = ["edit", "flow", "review", "status"].includes(action);
  const needsFiles = (stages.length > 0 && action !== "investigate") || action === "commit" || action === "status";
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const found = work.events.findLast((event) => event.action.kind === "analysis" && same(event.action.repo, device.repo))?.action;
  const foundPaths = found?.kind === "analysis" ? [...new Set(found.files.map((file) => file.replace(/:\d+$/, "")))].slice(0, 8) : [];
  const searched = [device.repo, ...(device.related ?? [])];
  const unread = work.repositories.filter((repo) => !searched.some((name) => same(name, repo)));
  const selected: Spec["choices"] = {};
  const selectors = stages.map((stage: Stage) => {
    const saved = choices[stage];
    const tool = device.tools.find((t) => t.provider === saved?.provider) ?? device.tools[0];
    if (!tool) return <p key={stage}>AI 도구를 찾지 못했습니다. CLI 설치 또는 로컬 모델 서버를 확인하세요.</p>;
    const model = saved?.provider === tool.provider && (!tool.models.length || tool.models.includes(saved.model))
      ? saved.model : tool.models[0] ?? "";
    selected[stage] = { provider: tool.provider, model };
    function choose(choice: Choice) {
      const next = { ...choices, [stage]: choice };
      setChoices(next);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* 현재 창에서만 유지 */ }
    }
    return <div key={stage} className="grid gap-3 sm:grid-cols-2">
      <Select id={"tool-" + stage} labelText={actions[stage] + " AI"} value={tool.provider}
        onChange={(e) => {
          const next = device.tools.find((t) => t.provider === e.target.value)!;
          choose({ provider: next.provider, model: next.models[0] ?? "" });
        }}>
        {device.tools.map((t) => <SelectItem value={t.provider} text={providers[t.provider]} key={t.provider} />)}
      </Select>
      {tool.models.length ? <Select id={"model-" + stage} labelText="모델" value={model}
        onChange={(e) => choose({ provider: tool.provider, model: e.target.value })}>
        {tool.models.map((m) => <SelectItem value={m} key={m} text={m} />)}
      </Select> : <TextInput id={"model-" + stage} labelText="모델 이름" placeholder="CLI 기본 모델" value={model}
        onChange={(e) => choose({ provider: tool.provider, model: e.target.value })} />}
    </div>;
  });
  function start() {
    setWarning("");
    const parsed = specSchema.safeParse({ action, choices: selected, paths: needsFiles ? paths.split("\n").map((v) => v.trim()).filter(Boolean) : [],
      includeDiff: diffable && includeDiff, note: action === "commit" ? note : undefined,
      base: action === "preview" ? base : action === "publish" ? preview?.spec.base : undefined,
      confirmation: action === "publish" ? preview?.report?.confirmation : undefined });
    if (!parsed.success) return setWarning("경로, 모델 또는 브랜치 이름을 확인하세요. 파일은 최대 8개입니다.");
    try { validateSpec(parsed.data, device); }
    catch (error) { return setWarning((error as Error).message); }
    const lines = [device.name + " · " + device.repo, actions[action],
      ...stages.map((s) => providers[selected[s]!.provider] + " " + selected[s]!.model),
      ...parsed.data.paths, action === "investigate" ? "작업 설명과 아래 저장소에서 찾은 파일을 AI에 보냅니다.\n" + searched.join("\n") : stages.length ? "작업 설명과 선택한 파일을 AI에 보냅니다." : "",
      parsed.data.includeDiff ? "코드 차이를 서버에 저장합니다." : "",
      action === "publish" ? preview?.report?.result : ""].filter((line): line is string => !!line);
    setConfirming({ spec: parsed.data, lines });
  }
  return <>
    {confirming && <Modal open size="sm" modalHeading="실행하시겠습니까?" primaryButtonText="실행" secondaryButtonText="취소"
      onRequestClose={() => setConfirming(null)}
      onRequestSubmit={() => { const { spec } = confirming; setConfirming(null); submit(spec); }}>
      <ul className="space-y-1 text-sm wrap-anywhere">
        {confirming.lines.map((line, index) => <li key={index} className="whitespace-pre-wrap">{line}</li>)}
      </ul>
    </Modal>}
    <fieldset disabled={disabled}><Stack gap={4}>
    <p className="text-xs wrap-anywhere text-(--cds-text-secondary)">{device.path}</p>
    <Select id="agent-action" labelText="실행 단계" value={action} onChange={(e) => { setAction(e.target.value as Action); setWarning(""); }}>
      {Object.entries(actions).map(([id, label]) => <SelectItem value={id} key={id} text={label} />)}
    </Select>
    {selectors}
    {action === "investigate" && <div className="space-y-1 text-sm wrap-anywhere">
      <p>작업 제목과 설명으로 관련 코드를 찾아 원인과 고칠 파일을 제안합니다. 파일은 바꾸지 않으며 몇 분 걸릴 수 있습니다.</p>
      <p>찾는 저장소: {searched.join(", ")}</p>
      {unread.length > 0 && <p>이 PC가 읽지 못하는 저장소: {unread.join(", ")}. 함께 찾으려면 <Link className="cds--link" href={folders}>연동 탭</Link>에서 폴더를 등록하세요.</p>}
    </div>}
    {needsFiles && foundPaths.length > 0 && <Button kind="tertiary" size="sm" onClick={() => setPaths(foundPaths.join("\n"))}>분석에서 찾은 파일 {foundPaths.length}개 넣기</Button>}
    {needsFiles && <TextArea id="agent-paths" rows={2} labelText="저장소 기준 파일 경로" helperText="한 줄에 한 파일씩 입력하세요. AI에는 Git이 추적하는 소스 파일을 최대 8개, 합계 120KB까지 보냅니다."
      value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="src/orders.ts" />}
    {["edit", "flow"].includes(action) && <p className="text-sm">먼저 작업 브랜치를 준비하세요. 수정은 지정한 파일에만 적용하며 커밋 전 직접 검토할 수 있습니다.</p>}
    {action === "commit" && <TextInput id="agent-note" labelText="커밋 메시지" value={note} onChange={(e) => setNote(e.target.value)} />}
    {action === "preview" && <TextInput id="agent-base" labelText="병합 대상 브랜치" value={base} onChange={(e) => setBase(e.target.value)} />}
    {action === "publish" && <pre className="whitespace-pre-wrap bg-app-surface-muted p-4">{preview?.report?.result ?? "검증 후 PR 미리보기를 먼저 실행하세요."}</pre>}
    {diffable && <Checkbox id="agent-diff" labelText="코드 비교를 위해 변경 내용을 서버에 저장 (경로를 비우면 추적 중인 전체 변경)" checked={includeDiff} onChange={(_, data) => setDiff(data.checked)} />}
    {warning && <p role="alert" className="text-sm">{warning}</p>}
    <Button size="md" disabled={disabled || (stages.length > 0 && !device.tools.length)} onClick={start}>{actions[action]} 실행</Button>
    </Stack></fieldset>
  </>;
}

export function AgentPanel({ task, onChange }: { task: TaskDetail; onChange(task: TaskDetail): void }) {
  const [view, setView] = useState<AgentView>();
  const [deviceId, setDevice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = "/tasks/" + task.id;
  const seq = useRef(0);
  const device = view?.devices.find((d) => d.id === deviceId) ?? (!deviceId && view?.devices.length === 1 ? view.devices[0] : undefined);
  const last = view?.jobs[0];
  const running = !!last && active(last.state);
  const refresh = useEffectEvent(async () => {
    if (busy) return;
    const current = ++seq.current;
    try {
      const next = await api<AgentView>("GET", path + "/agent");
      if (current !== seq.current) return;
      if (next.jobs[0] && !active(next.jobs[0].state) && (!view || running || next.jobs[0].id !== last?.id)) {
        const detail = await api<TaskDetail>("GET", path);
        if (current !== seq.current) return;
        if (detail.version !== task.version) onChange(detail);
      }
      setView(next);
    } catch (e) { if (current === seq.current) setError(failureText(e)); }
  });
  // 탭이 보이는 동안만 다시 읽는다. 가려지면 쉬고, 다시 보이면 바로 한 번 읽은 뒤 잇는다.
  useEffect(() => {
    let interval: number | undefined;
    const start = () => { interval ??= window.setInterval(() => void refresh(), running ? 2000 : 6000); };
    const stop = () => { window.clearInterval(interval); interval = undefined; };
    const changed = () => {
      if (document.visibilityState === "visible") { void refresh(); start(); } else stop();
    };
    const first = window.setTimeout(() => void refresh(), 0);
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", changed);
    return () => { window.clearTimeout(first); stop(); document.removeEventListener("visibilitychange", changed); };
  }, [path, running]);
  async function send(body: object) {
    seq.current++;
    setBusy(true);
    setError("");
    try { setView(await api<AgentView>("POST", path + "/agent", { body })); }
    catch (e) {
      setError(failureText(e));
      const detail = await api<TaskDetail>("GET", path).catch(() => null);
      if (detail && detail.version !== task.version) onChange(detail);
    }
    finally { setBusy(false); }
  }
  return <Stack gap={4}>
    <h3 className="text-base font-semibold wrap-anywhere">{task.title}</h3>
    {error && <InlineNotification kind="error" lowContrast title={error} role="alert" onCloseButtonClick={() => setError("")} />}
    {!view ? <p>연결된 PC를 확인하고 있습니다.</p> : view.devices.length ? <>
      <Select id="agent-device" labelText="연결된 PC와 저장소" value={device?.id ?? ""} disabled={running || busy} onChange={(e) => setDevice(e.target.value)}>
        {!device && <SelectItem value="" text="연결된 PC를 선택하세요." />}
        {view.devices.map((d) => <SelectItem key={d.id} value={d.id} text={d.name + " · " + d.repo + (view.devices.length > 1 ? " · " + d.path : "")} />)}
      </Select>
      {device && <Preferences key={device.id} folders={foldersPath(task.projectId)} device={device} work={task.work} disabled={busy || running}
        preview={view.jobs.find((j) => j.deviceId === device.id && j.spec.action === "preview" && j.state === "success" && j.version === task.version)}
        submit={(spec) => void send({ kind: "start", deviceId: device.id, expectedVersion: task.version, spec, confirm: true })} />}
    </> : <div className="space-y-3 bg-app-surface-muted p-4 text-sm">
      <strong>이 프로젝트의 저장소 폴더를 가진 PC가 연결돼 있지 않습니다.</strong>
      <p><Link className="cds--link" href={foldersPath(task.projectId)}>연동 탭의 내 PC의 저장소 폴더</Link>에서 PC를 연결하고 폴더를 등록하세요. 등록하면 여기에 자동으로 나타납니다.</p>
    </div>}
    {last && <div className="space-y-3 border-t border-(--cds-border-subtle-00) pt-4">
      <div className="flex items-center justify-between">
        <strong role="status">{actions[last.spec.action]} · {states[last.state]}</strong>
        {running && (last.state === "queued" || canStop(last.spec.action)) &&
          <Button kind="danger--tertiary" size="sm" disabled={busy || last.state === "stopping"} onClick={() => void send({ kind: "stop", jobId: last.id })}>중지</Button>}
      </div>
      <JobResult job={last} />
    </div>}
    {view?.jobs.slice(1).map((job) => <details key={job.id} className="text-sm">
      <summary className="cursor-pointer">{dateTime(job.createdAt)} · {actions[job.spec.action]} · {states[job.state]}</summary>
      <JobResult job={job} />
    </details>)}
  </Stack>;
}
