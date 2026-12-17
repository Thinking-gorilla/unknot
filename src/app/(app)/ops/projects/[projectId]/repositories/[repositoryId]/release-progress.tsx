"use client";

import { Button, InlineNotification, Select, SelectItem, Tag, TextInput } from "@carbon/react";
import { useState } from "react";
import { api, ApiFailure, dateTime, failureText, isConflict } from "@/lib/api";
import type { ReleaseDeployment, ReleasePlan } from "@/lib/release-plans";

type Options = { items: ReleaseDeployment[]; nextCursor: string | null; current: ReleaseDeployment | null };
type Action =
  | { action: "check" }
  | { action: "qa"; status: "passed" | "failed"; note: string }
  | { action: "deployment"; deploymentId: string; evidence?: string }
  | { action: "merge_back"; number: number; note: string };

function DeploymentLabel({ record }: { record: ReleaseDeployment }) {
  const name = record.version ?? record.commitSha?.slice(0, 12) ?? "버전 미기록";
  return <span className="break-all">
    {record.kind === "rollback" ? "롤백" : "배포"} {record.result === "success" ? "성공" : "실패"} ·{" "}
    {record.url && /^https?:\/\//i.test(record.url)
      ? <a className="cds--link" href={record.url} target="_blank" rel="noreferrer">{name}</a>
      : name}
    {" · "}{dateTime(record.at)}
  </span>;
}

const QA_LABELS = { passed: "통과", failed: "실패", stale: "다시 확인 필요" } as const;

export function ReleaseProgress({ path, plan, repo, canEdit, usable, onSaved, onConflict }: {
  path: string;
  plan: ReleasePlan;
  repo: string;
  canEdit: boolean;
  usable: boolean;
  onSaved(plan: ReleasePlan): void;
  onConflict(): void;
}) {
  const endpoint = `${path}/releases/${plan.id}`;
  const [options, setOptions] = useState<Options | null>(null);
  const [selected, setSelected] = useState("");
  const [evidence, setEvidence] = useState("");
  const [qaNote, setQaNote] = useState("");
  const [mergeNumber, setMergeNumber] = useState("");
  const [mergeNote, setMergeNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [feedback, setFeedback] = useState("");
  const [changed, setChanged] = useState<number[]>([]);

  async function load(cursor: string | null = null) {
    setLoading(true);
    setFailure(null);
    try {
      const next = await api<Options>("GET", cursor ? `${endpoint}?cursor=${encodeURIComponent(cursor)}` : endpoint);
      setOptions((current) => ({ ...next, items: cursor ? [...(current?.items ?? []), ...next.items] : next.items }));
    } catch (error) {
      setFailure(error);
    } finally {
      setLoading(false);
    }
  }

  async function act(input: Action) {
    setFailure(null);
    setFeedback("");
    setBusy(true);
    try {
      const result = await api<{ plan: ReleasePlan; changes: number[] }>("POST", endpoint, { body: { ...input, expectedVersion: plan.version } });
      setChanged(result.changes);
      onSaved(result.plan);
      if (input.action === "deployment") {
        setSelected("");
        setEvidence("");
        void load();
      }
      if (input.action === "qa" && !result.changes.length) setQaNote("");
      if (input.action === "merge_back") {
        setMergeNumber("");
        setMergeNote("");
      }
      setFeedback(result.changes.length
        ? "PR이 바뀌었습니다. 편집에서 최신 후보를 선택한 뒤 QA 결과를 다시 기록하세요."
        : input.action === "check" ? "선택한 PR의 커밋이 그대로입니다." : "릴리스 기록을 저장했습니다.");
    } catch (error) {
      setFailure(error);
      if (isConflict(error)) onConflict();
    } finally {
      setBusy(false);
    }
  }
  const changes = [...new Set([...changed, ...(plan.qa?.changes ?? [])])];
  const mergeError = failure instanceof ApiFailure && failure.fieldCode("number") === "NOT_ALLOWED";

  return (
    <div className="grid gap-4 border-t border-(--cds-border-subtle-00) pt-3">
      <section className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">릴리스 QA</h3>
          <Tag size="sm" type={plan.qa?.status === "passed" ? "green" : plan.qa ? "red" : "gray"}>{plan.qa ? QA_LABELS[plan.qa.status] : "미기록"}</Tag>
        </div>
        {plan.qa ? <p className="whitespace-pre-wrap break-words">{dateTime(plan.qa.at)} · {plan.qa.note}</p> : null}
        {changes.length ? <p className="text-app-danger-emphasis">변경된 PR · {changes.map((number) => `#${number}`).join(", ")}</p> : null}
        {canEdit ? (
          <div className="grid gap-2">
            <TextInput id={`qa-${plan.id}`} labelText="QA 근거" value={qaNote} maxLength={1000} disabled={busy} onChange={(event) => setQaNote(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              {plan.branches.length ? <Button size="sm" kind="ghost" disabled={busy || !usable} onClick={() => void act({ action: "check" })}>PR 변경 확인</Button> : null}
              <Button size="sm" kind="tertiary" disabled={!qaNote.trim() || busy || (!usable && !!plan.branches.length)}
                onClick={() => void act({ action: "qa", status: "passed", note: qaNote })}>QA 통과 기록</Button>
              <Button size="sm" kind="ghost" disabled={!qaNote.trim() || busy}
                onClick={() => void act({ action: "qa", status: "failed", note: qaNote })}>QA 실패 기록</Button>
            </div>
          </div>
        ) : null}
      </section>
      <section className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">GitHub 배포 기록</h3>
          <Button size="sm" kind="ghost" disabled={loading || busy} onClick={() => void load()}>
            {options ? "배포 기록 새로고침" : "배포 기록 조회"}
          </Button>
        </div>
        {options ? <p>현재 환경의 마지막 성공 기록 · {options.current ? <DeploymentLabel record={options.current} /> : "없음"}</p> : null}
        {plan.attempts.length ? (
          <ul className="grid gap-2 border-l-2 border-(--cds-border-subtle-00) pl-3">
            {plan.attempts.map((attempt) => (
              <li key={attempt.id}>
                <DeploymentLabel record={attempt} />
                {attempt.scopeVersion !== plan.scopeVersion ? <Tag size="sm" type="gray">이전 범위</Tag> : null}
                {attempt.evidence ? <p className="break-words text-(--cds-text-secondary)">{attempt.evidence}</p> : null}
                {attempt.rollback && !plan.attempts.some((item) => item.id === attempt.rollback?.id) ? (
                  <p className="mt-1"><DeploymentLabel record={attempt.rollback} /></p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-(--cds-text-secondary)">연결한 배포 기록이 없습니다.</p>}
        {options && canEdit ? (
          <div className="grid gap-2">
            <Select id={`release-deploy-${plan.id}`} labelText={`연결할 배포 기록 · ${plan.deploymentEnvironment}`} value={selected} disabled={busy || loading}
              onChange={(event) => setSelected(event.target.value)}>
              <SelectItem value="" text={options.items.length ? "기록을 선택하세요" : "연결할 새 기록이 없습니다"} />
              {options.items.map((record) => <SelectItem key={record.id} value={record.id}
                text={`${record.kind === "rollback" ? "롤백" : "배포"} ${record.result === "success" ? "성공" : "실패"} · ${record.version ?? record.commitSha?.slice(0, 12) ?? "—"} · ${dateTime(record.at)}`} />)}
            </Select>
            {options.nextCursor ? <Button size="sm" kind="ghost" disabled={loading || busy} onClick={() => void load(options.nextCursor)}>배포 기록 더 보기</Button> : null}
            <TextInput id={`release-deploy-evidence-${plan.id}`} labelText="배포 대조 근거" helperText="배포 SHA와 계획의 SHA가 다르거나 직접 추가한 변경이 있으면 포함 근거를 적으세요."
              value={evidence} maxLength={1000} disabled={busy} onChange={(event) => setEvidence(event.target.value)} />
            <Button size="sm" kind="tertiary" disabled={!selected || busy || loading}
              onClick={() => void act({ action: "deployment", deploymentId: selected, evidence: evidence.trim() || undefined })}>계획에 배포 기록 연결</Button>
          </div>
        ) : null}
      </section>
      {plan.mergeBackBranch ? (
        <section className="grid gap-2">
          <h3 className="font-semibold">핫픽스의 {plan.mergeBackBranch} 재반영</h3>
          {plan.mergeBack ? (
            <p>병합 확인 · <a className="cds--link" href={`https://github.com/${repo}/pull/${plan.mergeBack.number}`} target="_blank" rel="noreferrer">#{plan.mergeBack.number}</a> · {plan.mergeBack.note}</p>
          ) : <p className="text-(--cds-text-secondary)">재반영 확인 대기</p>}
          {canEdit && usable ? (
            <div className="grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
              <TextInput id={`merge-number-${plan.id}`} type="number" min={1} labelText="병합된 PR 번호" value={mergeNumber} disabled={busy}
                invalid={mergeError} invalidText={`${plan.mergeBackBranch}에 병합된 같은 저장소의 PR을 입력하세요.`}
                onChange={(event) => setMergeNumber(event.target.value)} />
              <TextInput id={`merge-note-${plan.id}`} labelText="핫픽스 포함 근거" value={mergeNote} maxLength={1000} disabled={busy}
                onChange={(event) => setMergeNote(event.target.value)} />
              <Button size="sm" kind="tertiary" disabled={!/^\d+$/.test(mergeNumber) || Number(mergeNumber) < 1 || !mergeNote.trim() || busy}
                onClick={() => void act({ action: "merge_back", number: Number(mergeNumber), note: mergeNote })}>재반영 확인</Button>
            </div>
          ) : null}
        </section>
      ) : null}
      {failure ? <InlineNotification kind="error" lowContrast hideCloseButton title={failureText(failure)} /> : null}
      {feedback ? <InlineNotification kind={changes.length ? "warning" : "success"} lowContrast hideCloseButton title={feedback} /> : null}
    </div>
  );
}
