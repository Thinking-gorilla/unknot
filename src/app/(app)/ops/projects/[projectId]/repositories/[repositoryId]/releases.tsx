"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, SkeletonText, Tag, TextArea, TextInput } from "@carbon/react";
import { useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText, fieldText, isConflict } from "@/lib/api";
import {
  DEPLOYMENT_ENVIRONMENT_DEFAULTS, MAX_RELEASE_BRANCHES, MAX_RELEASE_NOTES, RELEASE_STATUS_LABELS, type ReleaseCandidate,
  type ReleaseDeployment, type ReleaseEnvironment, type ReleaseKind, type ReleasePlan, type ReleaseReference,
} from "@/lib/release-plans";
import { EMPTY_RELEASE_BRANCHES, ReleaseBranchFields } from "../../release-branch-fields";
import type { RepoLink } from "../../repositories";
import { ReleaseProgress } from "./release-progress";

type Page<T> = { items: T[]; nextCursor: string | null };
type RepositoryPath = { path: string; link: RepoLink };
type PlanEditor = { plan?: ReleasePlan; fromStage?: ReleasePlan };
type CandidatePage = Page<ReleaseCandidate & { alreadyDeployed: boolean }> & { deployment: ReleaseDeployment | null; comparisonUnavailable: boolean };

function PullLink({ repo, pull }: { repo: string; pull: ReleaseCandidate }) {
  return <a className="cds--link" href={`https://github.com/${repo}/pull/${pull.number}`} target="_blank" rel="noreferrer">#{pull.number}</a>;
}

export function RepositoryReleases({ path, link, reloadRepository }: RepositoryPath & { reloadRepository(): Promise<void> }) {
  const [releases, setReleases] = useState<Page<ReleasePlan> | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editor, setEditor] = useState<PlanEditor | null>(null);
  const [notice, setNotice] = useState("");
  const canPlan = link.canPlanRelease;

  useEffect(() => {
    let active = true;
    api<Page<ReleasePlan>>("GET", `${path}/releases`).then(
      (result) => { if (active) { setReleases(result); setFailure(null); } },
      (error) => { if (active) setFailure(error); },
    );
    return () => { active = false; };
  }, [path, reload]);

  async function loadMore() {
    if (!releases?.nextCursor) return;
    setLoadingMore(true);
    setFailure(null);
    try {
      const next = await api<Page<ReleasePlan>>("GET", `${path}/releases?cursor=${encodeURIComponent(releases.nextCursor)}`);
      setReleases({ items: [...releases.items, ...next.items], nextCursor: next.nextCursor });
    } catch (error) {
      setFailure(error);
    } finally {
      setLoadingMore(false);
    }
  }

  function saveDisplayedPlan(saved: ReleasePlan) {
    setReleases((current) => current && ({
      ...current,
      items: current.items.some((item) => item.id === saved.id)
        ? current.items.map((item) => item.id === saved.id ? saved : item)
        : [saved, ...current.items],
    }));
  }

  return (
    <div className="grid gap-6">
      <ReleaseBranchSettings key={link.version} path={path} link={link} reloadRepository={reloadRepository} onSaved={() => setNotice("배포 환경 브랜치를 저장했습니다.")} />
      <section aria-labelledby="release-plans-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="release-plans-heading" className="text-lg font-semibold">릴리스 계획</h2>
          {canPlan && !editor ? (
            <Button size="sm" disabled={!link.releaseBranches || loadingMore} onClick={() => { setEditor({}); setNotice(""); }}>
              새 릴리스
            </Button>
          ) : null}
        </div>
        {notice ? <InlineNotification className="mb-3" kind="success" lowContrast title={notice} onCloseButtonClick={() => setNotice("")} /> : null}
        {editor && canPlan ? (
          <ReleaseEditor
            key={editor.plan?.id ?? editor.fromStage?.id ?? "new"}
            path={path}
            link={link}
            plan={editor.plan ?? null}
            fromStage={editor.fromStage ?? null}
            onCancel={() => setEditor(null)}
            onConflict={() => {
              setReload((value) => value + 1);
              void reloadRepository();
            }}
            onSaved={(saved) => {
              saveDisplayedPlan(saved);
              setEditor(null);
              setNotice(`${saved.name} 릴리스 계획을 저장했습니다.`);
            }}
          />
        ) : null}
        {failure ? (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <InlineNotification kind="error" lowContrast hideCloseButton title={failureText(failure)} />
            <Button size="sm" kind="ghost" onClick={() => setReload((value) => value + 1)}>다시 불러오기</Button>
          </div>
        ) : null}
        {!releases && !failure ? <SkeletonText paragraph lineCount={3} /> : null}
        {releases?.items.length === 0 && !editor ? <p className="border border-(--cds-border-subtle-00) p-4 text-sm text-(--cds-text-secondary)">저장한 릴리스 계획이 없습니다.</p> : null}
        <div className="grid gap-2">
          {releases?.items.map((plan) => (
            <details key={plan.id} className="border border-(--cds-border-subtle-00) bg-app-surface px-4 py-3">
              <summary className="cursor-pointer">
                <span className="ml-1 font-semibold">{plan.name}</span>
                <Tag size="sm" type={plan.environment === "prod" ? "purple" : "blue"}>{plan.environment}</Tag>
                {plan.kind === "hotfix" ? <Tag size="sm" type="magenta">핫픽스</Tag> : null}
                <span className="break-all font-mono text-xs text-(--cds-text-secondary)">{plan.targetBranch}</span>
                <span className="ml-2 text-xs text-(--cds-text-secondary)">{RELEASE_STATUS_LABELS[plan.status]}</span>
              </summary>
              <div className="mt-3 grid gap-3 border-t border-(--cds-border-subtle-00) pt-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="break-all text-(--cds-text-secondary)">{plan.sourceBranch} → {plan.targetBranch} · {plan.deploymentEnvironment} · {dateTime(plan.updatedAt)} 수정</p>
                  {canPlan ? <div className="flex flex-wrap gap-2">
                    <Button size="sm" kind="tertiary" disabled={!!editor || loadingMore} onClick={() => { setEditor({ plan }); setNotice(""); }}>편집</Button>
                    {plan.environment === "stage" && link.releaseBranches ? (
                      <Button size="sm" kind="tertiary" disabled={!!editor || loadingMore} onClick={() => { setEditor({ fromStage: plan }); setNotice(""); }}>prod 초안 만들기</Button>
                    ) : null}
                  </div> : null}
                </div>
                {plan.groupName ? <p>릴리스 그룹 · {plan.groupName}</p> : null}
                {plan.promotion ? <p>stage 기준 · {plan.promotion.stageName}{plan.promotion.reason ? ` · ${plan.promotion.reason}` : ""}</p> : null}
                <div>
                  <h3 className="mb-1 font-semibold">포함 브랜치 ({plan.branches.length})</h3>
                  <ul className="grid gap-1">
                    {plan.branches.map((pull) => (
                      <li key={pull.number} className="break-words">
                        <span className="font-mono">{pull.branch}</span>{" "}
                        <span className="font-mono text-xs text-(--cds-text-secondary)" title={pull.sha}>{pull.sha.slice(0, 12)}</span>{" · "}
                        <PullLink repo={link.repository.fullName} pull={pull} /> {pull.title}
                      </li>
                    ))}
                  </ul>
                </div>
                {plan.references.length ? (
                  <div>
                    <h3 className="mb-1 font-semibold">직접 추가한 변경</h3>
                    <ul className="grid gap-1">
                      {plan.references.map((reference) => (
                        <li key={`${reference.kind}:${reference.ref}`} className="break-words">{REFERENCE_LABELS[reference.kind]} · {reference.ref} · {reference.reason}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div>
                  <h3 className="mb-1 font-semibold">릴리스 노트</h3>
                  <p className="whitespace-pre-wrap break-words bg-app-surface-muted p-3">{plan.notes || "작성한 노트가 없습니다."}</p>
                </div>
                <ReleaseProgress path={path} plan={plan} canEdit={canPlan && !editor} usable={link.usable} repo={link.repository.fullName} onSaved={saveDisplayedPlan}
                  onConflict={() => setReload((value) => value + 1)} />
              </div>
            </details>
          ))}
        </div>
        {releases?.nextCursor ? <Button className="mt-3" size="sm" kind="ghost" disabled={loadingMore || !!editor} onClick={() => void loadMore()}>릴리스 더 보기</Button> : null}
      </section>
    </div>
  );
}

function ReleaseBranchSettings({ path, link, reloadRepository, onSaved }: RepositoryPath & { reloadRepository(): Promise<void>; onSaved(): void }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(link.releaseBranches ?? EMPTY_RELEASE_BRANCHES);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      await api("PUT", `${path}/release-branches`, { body: { expectedVersion: link.version, releaseBranches: values } });
      await reloadRepository();
      onSaved();
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="border border-(--cds-border-subtle-00) bg-app-surface p-4" aria-labelledby="release-branches-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="release-branches-heading" className="font-semibold">배포 환경 브랜치</h2>
        {!open && link.can.includes("edit") && link.usable ? (
          <Button size="sm" kind="tertiary" onClick={() => setOpen(true)}>{link.releaseBranches ? "브랜치 변경" : "브랜치 설정"}</Button>
        ) : null}
      </div>
      {link.releaseBranches ? (
        <dl className="mt-2 grid gap-2 sm:grid-cols-3">
          {Object.entries(link.releaseBranches).map(([environment, branch]) => (
            <div key={environment} className="min-w-0">
              <dt className="text-xs text-(--cds-text-secondary)">{environment}</dt>
              <dd className="break-all font-mono text-sm">{branch}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="mt-2 text-sm text-(--cds-text-secondary)">릴리스 계획을 만들려면 dev·stage·prod 브랜치를 설정하세요.</p>}
      {open ? (
        <form className="mt-4 grid gap-3" onSubmit={(event) => void save(event)}>
          <ReleaseBranchFields prefix="repo-release-branches" value={values} onChange={setValues} failure={failure} disabled={busy} />
          {failure ? <InlineNotification kind="error" lowContrast hideCloseButton title={failureText(failure)} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={busy || Object.values(values).some((value) => !value.trim())}>설정 저장</Button>
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => { setOpen(false); setValues(link.releaseBranches ?? EMPTY_RELEASE_BRANCHES); setFailure(null); }}>취소</Button>
            {isConflict(failure) ? <Button size="sm" kind="ghost" onClick={() => void reloadRepository()}>최신 설정 불러오기</Button> : null}
          </div>
        </form>
      ) : null}
    </section>
  );
}

const REFERENCE_LABELS = { commit: "커밋", tag: "태그", configuration: "설정 변경" } as const;

function ReleaseEditor({ path, link, plan, fromStage, onSaved, onCancel, onConflict }: RepositoryPath & {
  plan: ReleasePlan | null;
  fromStage: ReleasePlan | null;
  onSaved(plan: ReleasePlan): void;
  onCancel(): void;
  onConflict(): void;
}) {
  const [configuration] = useState(() => ({ branches: link.releaseBranches, version: link.version }));
  const [environment, setEnvironment] = useState<ReleaseEnvironment>(plan?.environment ?? (fromStage ? "prod" : "stage"));
  const [kind, setKind] = useState<ReleaseKind>(plan?.kind ?? "standard");
  const [name, setName] = useState(plan?.name ?? fromStage?.name ?? "");
  const [notes, setNotes] = useState(plan?.notes ?? fromStage?.notes ?? "");
  const [selected, setSelected] = useState<ReleaseCandidate[]>(plan?.branches ?? fromStage?.branches ?? []);
  const [references, setReferences] = useState<ReleaseReference[]>(plan?.references ?? fromStage?.references ?? []);
  const [groupName, setGroupName] = useState(plan?.groupName ?? fromStage?.groupName ?? "");
  const [deploymentEnvironment, setDeploymentEnvironment] = useState(plan?.deploymentEnvironment ?? "");
  const [promotionReason, setPromotionReason] = useState(plan?.promotion?.reason ?? "");
  const [candidates, setCandidates] = useState<CandidatePage | null>(null);
  const [candidateFailure, setCandidateFailure] = useState("");
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const source = plan?.sourceBranch ?? fromStage?.sourceBranch ?? (kind === "hotfix" ? configuration.branches?.prod : configuration.branches?.dev);
  const target = plan?.targetBranch ?? configuration.branches?.[environment];
  const repo = link.repository.fullName;

  async function loadCandidates(cursor: string | null = null) {
    setLoadingCandidates(true);
    setCandidateFailure("");
    try {
      const query = new URLSearchParams();
      if (plan) query.set("releaseId", plan.id);
      if (fromStage) query.set("stageId", fromStage.id);
      query.set("kind", kind);
      query.set("environment", environment);
      query.set("deploymentEnvironment", deploymentEnvironment.trim() || DEPLOYMENT_ENVIRONMENT_DEFAULTS[environment]);
      if (cursor) query.set("cursor", cursor);
      const next = await api<CandidatePage>("GET", `${path}/release-branches?${query}`);
      setCandidates((current) => {
        const found = new Map(cursor ? current?.items.map((item) => [item.number, item]) : []);
        for (const item of next.items) found.set(item.number, item);
        return { ...next, items: Array.from(found.values()), comparisonUnavailable: next.comparisonUnavailable || (!!cursor && current?.comparisonUnavailable === true) };
      });
    } catch (error) {
      setCandidateFailure(failureText(error));
    } finally {
      setLoadingCandidates(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || (!selected.length && !references.length) || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const content = {
        name, notes, branches: selected.map(({ number, sha }) => ({ number, sha })), references,
        groupName: groupName.trim() || null, deploymentEnvironment: deploymentEnvironment.trim() || DEPLOYMENT_ENVIRONMENT_DEFAULTS[environment],
        promotionReason,
      };
      const saved = plan
        ? await api<ReleasePlan>("PATCH", `${path}/releases/${plan.id}`, { body: { ...content, expectedVersion: plan.version } })
        : await api<ReleasePlan>("POST", `${path}/releases`, { body: {
          ...content, environment, kind, expectedRepositoryVersion: configuration.version,
          fromStage: fromStage ? { id: fromStage.id, version: fromStage.version } : undefined,
        } });
      onSaved(saved);
    } catch (error) {
      setFailure(error);
      if (isConflict(error)) onConflict();
    } finally {
      setBusy(false);
    }
  }

  const nameError = failure instanceof ApiFailure ? failure.fieldCode("name") : undefined;
  const duplicateBranches = failure instanceof ApiFailure && failure.fieldCode("branches") === "DUPLICATE";
  const fieldError = (field: string) => failure instanceof ApiFailure ? failure.fieldCode(field) : undefined;
  const baseline = plan?.promotion ?? fromStage;
  const branchKey = (item: ReleaseCandidate) => `${item.number}:${item.sha}`;
  const referenceKey = (item: ReleaseReference) => JSON.stringify([item.kind, item.ref.trim(), item.reason.trim()]);
  const removed = baseline?.branches.filter((item) => !selected.some((branch) => branchKey(branch) === branchKey(item))) ?? [];
  const added = baseline ? selected.filter((item) => !baseline.branches.some((branch) => branchKey(branch) === branchKey(item))) : [];
  const removedRefs = baseline?.references.filter((item) => !references.some((reference) => referenceKey(reference) === referenceKey(item))) ?? [];
  const addedRefs = baseline ? references.filter((item) => !baseline.references.some((reference) => referenceKey(reference) === referenceKey(item))) : [];
  const scopeDiff = removed.length + added.length + removedRefs.length + addedRefs.length > 0;
  const busyFields = busy || loadingCandidates;

  return (
    <form className="mb-4 grid gap-4 border border-(--cds-border-subtle-00) bg-app-surface p-4" onSubmit={(event) => void save(event)}>
      <h3 className="font-semibold">{plan ? `${plan.name} 편집` : fromStage ? `${fromStage.name}에서 prod 초안 만들기` : "새 릴리스 계획"}</h3>
      <div className="grid gap-3 sm:grid-cols-[minmax(12rem,1fr)_2fr]">
        <Select id="release-environment" labelText="대상 환경" value={environment} disabled={!!plan || !!fromStage || kind === "hotfix" || busyFields}
          onChange={(event) => { setEnvironment(event.target.value === "prod" ? "prod" : "stage"); setCandidates(null); }}>
          <SelectItem value="stage" text="stage" />
          <SelectItem value="prod" text="prod" />
        </Select>
        <TextInput id="release-name" labelText="릴리스 이름 또는 버전" maxLength={100} value={name} disabled={busy} onChange={(event) => setName(event.target.value)}
          invalid={!!nameError} invalidText={nameError === "DUPLICATE" ? "같은 환경에 이 이름의 릴리스가 있습니다." : fieldText(nameError)} />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select id="release-kind" labelText="릴리스 유형" value={kind} disabled={!!plan || !!fromStage || busyFields} onChange={(event) => {
          const next = event.target.value === "hotfix" ? "hotfix" : "standard";
          setKind(next);
          if (next === "hotfix") setEnvironment("prod");
          setSelected([]);
          setCandidates(null);
        }}>
          <SelectItem value="standard" text="일반" />
          <SelectItem value="hotfix" text="운영 핫픽스" />
        </Select>
        <TextInput id="release-group" labelText="릴리스 그룹 (선택)" helperText="여러 저장소에서 같은 그룹 이름을 쓰면 프로젝트에서 함께 확인합니다."
          value={groupName} maxLength={100} disabled={busy} onChange={(event) => setGroupName(event.target.value)}
          invalid={!!fieldError("groupName")} invalidText={fieldText(fieldError("groupName"))} />
        <TextInput id="release-deployment-env" labelText="GitHub 배포 환경 이름" placeholder={DEPLOYMENT_ENVIRONMENT_DEFAULTS[environment]}
          value={deploymentEnvironment} maxLength={100} disabled={busyFields || !!plan?.attempts.length}
          onChange={(event) => { setDeploymentEnvironment(event.target.value); setCandidates(null); }}
          invalid={!!fieldError("deploymentEnvironment")} invalidText={fieldText(fieldError("deploymentEnvironment"))} />
      </div>
      <p className="break-all font-mono text-sm text-(--cds-text-secondary)">{source} → {target}</p>
      <fieldset className="min-w-0 border-t border-(--cds-border-subtle-00) pt-3">
        <legend className="pr-2 text-sm font-semibold">포함 브랜치 ({selected.length}/{MAX_RELEASE_BRANCHES})</legend>
        {selected.length ? (
          <ul className="mb-3 grid gap-1 text-sm">
            {selected.map((pull) => (
              <li key={pull.number} className="flex flex-wrap items-center gap-2">
                <span className="break-all font-mono">{pull.branch}</span>
                <span className="font-mono text-xs text-(--cds-text-secondary)" title={pull.sha}>{pull.sha.slice(0, 12)}</span>
                <PullLink repo={repo} pull={pull} />
                <Button size="sm" kind="ghost" disabled={busy} onClick={() => setSelected((items) => items.filter((item) => item.number !== pull.number))}>빼기</Button>
              </li>
            ))}
          </ul>
        ) : <p className="mb-3 text-sm text-(--cds-text-secondary)">브랜치를 선택하거나 변경 근거를 직접 추가하세요.</p>}
        <p className="mb-2 text-sm text-(--cds-text-secondary)">같은 저장소에서 기준 브랜치로 열린 PR과 이미 병합된 PR을 가져옵니다.</p>
        {link.usable ? (
          <Button size="sm" kind="tertiary" disabled={loadingCandidates || busy} onClick={() => void loadCandidates()}>
            {loadingCandidates ? "불러오는 중" : candidates ? "후보 새로고침" : "GitHub 후보 불러오기"}
          </Button>
        ) : null}
        {candidateFailure ? <InlineNotification className="mt-2" kind="error" lowContrast hideCloseButton title={candidateFailure} /> : null}
        {candidates?.deployment ? <p className="mt-2 text-sm text-(--cds-text-secondary)">최근 성공 기록 · {candidates.deployment.version ?? candidates.deployment.commitSha?.slice(0, 12) ?? candidates.deployment.kind} · {dateTime(candidates.deployment.at)}</p> : null}
        {candidates?.comparisonUnavailable ? <p className="mt-2 text-sm text-(--cds-text-secondary)">일부 PR은 최근 배포의 커밋과 비교할 수 없습니다.</p> : null}
        {candidates && !candidates.items.length ? <p className="mt-2 text-sm">이 페이지에 선택할 브랜치가 없습니다.</p> : null}
        {candidates?.items.length ? (
          <ul className="mt-3 max-h-80 divide-y divide-(--cds-border-subtle-00) overflow-y-auto border border-(--cds-border-subtle-00)">
            {candidates.items.map((pull) => {
              const checked = selected.some((item) => item.number === pull.number && item.sha === pull.sha);
              const replaces = selected.some((item) => item.branch === pull.branch || item.number === pull.number);
              return (
                <li key={pull.number} className="min-w-0 px-3 py-2">
                  <Checkbox id={`release-pull-${pull.number}`} checked={checked}
                    disabled={busy || (!checked && !replaces && selected.length >= MAX_RELEASE_BRANCHES)}
                    labelText={<span className="break-all font-mono">{pull.branch} · {pull.sha.slice(0, 12)}</span>}
                    onChange={(_, { checked: include }) => setSelected((items) => {
                      const rest = items.filter((item) => item.number !== pull.number && item.branch !== pull.branch);
                      return include ? [...rest, pull] : rest;
                    })} />
                  <p className="break-words pl-6 text-sm text-(--cds-text-secondary)">
                    <PullLink repo={repo} pull={pull} /> {pull.title} · {pull.state === "merged" ? "병합됨" : "열림"}
                    {pull.alreadyDeployed ? <Tag size="sm" type="green">최근 배포에 포함</Tag> : null}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : null}
        {candidates?.nextCursor ? <Button className="mt-2" size="sm" kind="ghost" disabled={loadingCandidates || busy} onClick={() => void loadCandidates(candidates.nextCursor)}>후보 더 보기</Button> : null}
      </fieldset>
      <fieldset className="min-w-0 border-t border-(--cds-border-subtle-00) pt-3">
        <legend className="pr-2 text-sm font-semibold">직접 추가한 변경 ({references.length}/20)</legend>
        <div className="grid gap-3">
          {references.map((reference, index) => (
            <div key={index} className="grid items-end gap-2 border border-(--cds-border-subtle-00) p-3 sm:grid-cols-[1fr_2fr_2fr_auto]">
              <Select id={`release-ref-kind-${index}`} labelText="종류" value={reference.kind} disabled={busy}
                onChange={(event) => setReferences((items) => items.map((item, i) => i === index ? { ...item, kind: event.target.value as ReleaseReference["kind"] } : item))}>
                {Object.entries(REFERENCE_LABELS).map(([value, label]) => <SelectItem key={value} value={value} text={label} />)}
              </Select>
              <TextInput id={`release-ref-${index}`} labelText={reference.kind === "commit" ? "전체 커밋 SHA" : "태그 또는 변경 이름"}
                value={reference.ref} maxLength={255} disabled={busy} invalid={!!fieldError(`references.${index}.ref`)} invalidText={fieldText(fieldError(`references.${index}.ref`))}
                onChange={(event) => setReferences((items) => items.map((item, i) => i === index ? { ...item, ref: event.target.value } : item))} />
              <TextInput id={`release-ref-reason-${index}`} labelText="포함 근거" value={reference.reason} maxLength={1000} disabled={busy}
                onChange={(event) => setReferences((items) => items.map((item, i) => i === index ? { ...item, reason: event.target.value } : item))} />
              <Button size="sm" kind="ghost" disabled={busy} onClick={() => setReferences((items) => items.filter((_, i) => i !== index))}>빼기</Button>
            </div>
          ))}
          <Button size="sm" kind="tertiary" disabled={busy || references.length >= 20}
            onClick={() => setReferences((items) => [...items, { kind: "commit", ref: "", reason: "" }])}>변경 근거 추가</Button>
        </div>
      </fieldset>
      {baseline ? (
        <div className="grid gap-2 bg-app-surface-muted p-3 text-sm">
          <h4 className="font-semibold">stage 대비 변경</h4>
          <p>{scopeDiff ? "PR 커밋이 바뀌면 이전 SHA는 제외되고 새 SHA가 추가된 것으로 표시합니다." : "stage 계획과 같은 범위입니다."}</p>
          {removed.length || removedRefs.length ? <p className="break-all">제외 · {[...removed.map((item) => `#${item.number} (${item.sha.slice(0, 12)})`), ...removedRefs.map((item) => item.ref)].join(", ")}</p> : null}
          {added.length || addedRefs.length ? <p className="break-all">추가 · {[...added.map((item) => `#${item.number} (${item.sha.slice(0, 12)})`), ...addedRefs.map((item) => item.ref)].join(", ")}</p> : null}
          {scopeDiff || promotionReason ? <TextInput id="release-promotion-reason" labelText="범위를 바꾼 사유" value={promotionReason}
            maxLength={1000} disabled={busy} onChange={(event) => setPromotionReason(event.target.value)} /> : null}
        </div>
      ) : null}
      <TextArea id="release-notes" labelText="릴리스 노트" helperText="Markdown으로 작성할 수 있습니다." rows={7} maxLength={MAX_RELEASE_NOTES} maxCount={MAX_RELEASE_NOTES}
        value={notes} disabled={busy} onChange={(event) => setNotes(event.target.value)} />
      {failure ? (
        <InlineNotification kind="error" lowContrast hideCloseButton title={duplicateBranches ? "같은 브랜치를 여러 번 포함할 수 없습니다." : failureText(failure)}
          subtitle={isConflict(failure) ? "편집을 취소한 뒤 최신 기록을 열어 주세요." : undefined} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={busy || !name.trim() || (!selected.length && !references.length) ||
          references.some((item) => !item.ref.trim() || !item.reason.trim()) || (scopeDiff && !promotionReason.trim()) || isConflict(failure)}>릴리스 계획 저장</Button>
        <Button size="sm" kind="ghost" disabled={busy} onClick={onCancel}>취소</Button>
      </div>
    </form>
  );
}
