"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import {
  Button, InlineNotification, RadioButton, RadioButtonGroup, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag,
  TextInput,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useEffect, useState, type ReactNode } from "react";
import {
  api, ApiFailure, dateTime, DEPLOYMENT_KIND_NAMES, DEPLOYMENT_RESULT_NAMES, DEPLOYMENT_RESULT_TAGS, failureText, ISSUE_IMPORT_MODE_NAMES, shortSha,
} from "@/lib/api";

// ── 응답 모양(서버 recordView, API 명세 19.2·19.4) ──────────────

export type DeploymentRecord = {
  id: string;
  kind: string;
  environment: string | null;
  isProduction: boolean;
  result: string;
  version: string | null;
  commitSha: string | null;
  url: string | null;
  occurredAt: string;
  rolledBackAt: string | null;
};
export type RepoRef = { id: string; label: string; fullName: string };
export type ProjectRecord = DeploymentRecord & { repository: RepoRef & { removed: boolean }; designatedCycles: { id: string; number: number }[] };
export type CycleRelease = { repository?: RepoRef; deployment: DeploymentRecord; setBy: { name: string }; setAt: string | null; valid: boolean } | null;
type Page = { items: ProjectRecord[]; nextCursor: string | null };
type Run = (action: () => Promise<unknown>, done: string | ((result: unknown) => string)) => Promise<boolean>;

/** 기록을 부르는 이름: 버전이 있으면 버전, 없으면 커밋 앞 7자. */
export const recordName = (record: DeploymentRecord) => record.version ?? shortSha(record.commitSha);
/** 주기 근거·운영 반영 확인에 쓸 수 있는 기록(코드·상태 정의서 15.5). */
export const isReleaseCandidate = (record: DeploymentRecord) => record.kind === "deployment" && record.result === "success" && record.isProduction && !record.rolledBackAt;

const Ext = ({ href, children }: { href: string | null; children: ReactNode }) =>
  href ? (
    <a className="cds--link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

export function EnvironmentText({ record }: { record: DeploymentRecord }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-mono">{record.environment ?? "—"}</span>
      {record.isProduction ? (
        <Tag size="sm" type="blue">
          운영
        </Tag>
      ) : null}
    </span>
  );
}

export function ResultTag({ record }: { record: DeploymentRecord }) {
  return (
    <Tag size="sm" type={DEPLOYMENT_RESULT_TAGS[record.result] ?? "gray"}>
      {DEPLOYMENT_RESULT_NAMES[record.result] ?? record.result}
    </Tag>
  );
}

export function RolledBack({ at }: { at: string | null }) {
  return at ? (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Tag size="sm" type="red">
        롤백됨
      </Tag>
      <span className="text-xs text-(--cds-text-secondary)">{dateTime(at)}</span>
    </span>
  ) : (
    <>—</>
  );
}

const pathOf = (projectId: string, filters: Record<string, string>, cursor?: string | null) => {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
  if (cursor) query.set("cursor", cursor);
  const text = query.toString();
  return `/projects/${projectId}/deployments${text ? `?${text}` : ""}`;
};

// ── 배포 이력(F-24, API 명세 19.4) ──────────────────────────────

/**
 * 프로젝트 저장소들의 릴리스·배포·롤백·승인 기록(API 명세 23.2). 저장소가 없으면 안내만 한다.
 * fixed 를 주면 그 저장소만 보여 주고 저장소 거르기·이름표 열을 숨긴다(SCR-48).
 */
export function DeploymentHistory({ projectId, repositories, fixed }: { projectId: string; repositories: RepoRef[]; fixed?: RepoRef }) {
  const [filters, setFilters] = useState({ kind: "", result: "", environment: "", repository: fixed?.id ?? "" });
  const repository = repositories.length ? repositories : null;
  const [environment, setEnvironment] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);

  useEffect(() => {
    if (!repository) return;
    let live = true;
    api<Page>("GET", pathOf(projectId, filters)).then(
      (next) => {
        if (!live) return;
        setPage(next);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [projectId, repository, filters]);

  const change = (patch: Partial<typeof filters>) => {
    setPage(null);
    setFilters((current) => ({ ...current, ...patch }));
  };
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<Page>("GET", pathOf(projectId, filters, page.nextCursor));
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  };

  if (!repository)
    return <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">GitHub 저장소를 연결하면 그 저장소의 릴리스·배포·롤백·승인 기록이 여기에 쌓입니다.</p>;

  return (
    <div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">
        {fixed ? <span className="font-mono">{fixed.fullName}</span> : "연결한 저장소"}에서 GitHub이 알려 준 기록입니다. unknot은 배포를 실행하거나 승인하지 않습니다. 운영 환경은 GitHub의 운영 표시나 환경 이름(production·prod·live)으로 판단합니다.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        {fixed ? null : (
          <div className="w-44">
            <Select id="dep-repo" labelText="저장소" size="md" value={filters.repository} onChange={(e) => change({ repository: e.target.value })}>
              <SelectItem value="" text="전체" />
              {repositories.map((repo) => (
                <SelectItem key={repo.id} value={repo.id} text={`${repo.label} · ${repo.fullName}`} />
              ))}
            </Select>
          </div>
        )}
        <div className="w-40">
          <Select id="dep-kind" labelText="종류" size="md" value={filters.kind} onChange={(e) => change({ kind: e.target.value })}>
            <SelectItem value="" text="전체" />
            {Object.entries(DEPLOYMENT_KIND_NAMES).map(([value, text]) => (
              <SelectItem key={value} value={value} text={text} />
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select id="dep-result" labelText="결과" size="md" value={filters.result} onChange={(e) => change({ result: e.target.value })}>
            <SelectItem value="" text="전체" />
            {Object.entries(DEPLOYMENT_RESULT_NAMES).map(([value, text]) => (
              <SelectItem key={value} value={value} text={text} />
            ))}
          </Select>
        </div>
        <form
          className="flex min-w-0 max-w-full items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (environment.trim() !== filters.environment) change({ environment: environment.trim() });
          }}
        >
          <div className="w-48 min-w-0">
            <TextInput id="dep-env" labelText="환경" size="md" placeholder="예: production" maxLength={100} value={environment} onChange={(e) => setEnvironment(e.target.value)} />
          </div>
          <Button className="shrink-0" type="submit" size="md" kind="tertiary">
            조회
          </Button>
        </form>
      </div>
      {error ? <InlineNotification className="mb-3" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={4} />
      ) : page.items.length === 0 ? (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">
          {filters.kind || filters.result || filters.environment || (!fixed && filters.repository) ? "조건에 맞는 기록이 없습니다." : "아직 받은 기록이 없습니다. GitHub에서 배포하거나 릴리스를 게시하면 여기에 나타납니다."}
        </p>
      ) : (
        <>
          <ScrollableRegion label="배포 이력 가로 스크롤">
            <Table size="md" aria-label="배포 이력">
              <TableHead>
                <TableRow>
                  {fixed ? null : <TableHeader>저장소</TableHeader>}
                  <TableHeader>종류</TableHeader>
                  <TableHeader>환경</TableHeader>
                  <TableHeader>결과</TableHeader>
                  <TableHeader>버전</TableHeader>
                  <TableHeader>커밋</TableHeader>
                  <TableHeader>시각</TableHeader>
                  <TableHeader>롤백</TableHeader>
                  <TableHeader>근거로 지정한 주기</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {page.items.map((record) => (
                  <TableRow key={record.id}>
                    {fixed ? null : (
                      <TableCell>
                        <span title={record.repository.fullName}>{record.repository.label}</span>
                        {record.repository.removed ? <span className="ml-1 text-xs text-(--cds-text-helper)">(뺀 연결)</span> : null}
                      </TableCell>
                    )}
                    <TableCell>{DEPLOYMENT_KIND_NAMES[record.kind] ?? record.kind}</TableCell>
                    <TableCell>
                      <EnvironmentText record={record} />
                    </TableCell>
                    <TableCell>
                      <ResultTag record={record} />
                    </TableCell>
                    <TableCell>
                      <Ext href={record.url}>{record.version ?? "—"}</Ext>
                    </TableCell>
                    <TableCell className="font-mono">{shortSha(record.commitSha)}</TableCell>
                    <TableCell className="whitespace-nowrap">{dateTime(record.occurredAt)}</TableCell>
                    <TableCell>
                      <RolledBack at={record.rolledBackAt} />
                    </TableCell>
                    <TableCell>{record.designatedCycles.length ? record.designatedCycles.map((c) => `주기 ${c.number}`).join(", ") : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollableRegion>
          {page.nextCursor ? (
            <Button className="mt-3" size="md" kind="ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? "불러오는 중…" : "더 보기"}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

// ── 주기 운영 반영 근거(F-24) ───────────────────────────────────

/** 진행 중 주기에 운영·성공·롤백되지 않은 배포 하나를 근거로 지정한다. */
export function ReleaseModal({
  projectId,
  repository,
  cycleNumber,
  current,
  referenceOnly,
  onClose,
  onSubmit,
}: {
  projectId: string;
  repository: RepoRef;
  cycleNumber: number;
  current: string | null;
  referenceOnly: boolean;
  onClose(): void;
  onSubmit(deploymentId: string): Promise<boolean>;
}) {
  const [items, setItems] = useState<ProjectRecord[] | null>(null);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Page>("GET", pathOf(projectId, { kind: "deployment", result: "success", repository: repository.id, limit: "100" })).then(
      (page) => setItems(page.items.filter(isReleaseCandidate)),
      (failure) => setError(failureText(failure)),
    );
  }, [projectId, repository.id]);
  return (
    <Modal
      open
      size="md"
      modalHeading={`주기 ${cycleNumber} 운영 반영 근거 지정 · ${repository.label}`}
      primaryButtonText="지정"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !choice || choice === current}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const ok = await onSubmit(choice);
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          <span className="font-mono">{repository.fullName}</span>의 <strong>운영 환경</strong>에 <strong>성공</strong>했고 <strong>롤백되지 않은</strong> 배포만 고를 수 있습니다. 나중에 그 배포가 롤백되면 지정이 무효가 되어 운영 반영 단계로 돌아갑니다.
        </p>
        {referenceOnly ? (
          <InlineNotification kind="info" lowContrast hideCloseButton title="참고 기록으로만 남습니다." subtitle="이 주기에는 코드 변경 티켓이 있어 운영 반영은 티켓마다의 운영 반영 확인으로 판단합니다." />
        ) : null}
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} /> : null}
        {!items ? (
          error ? null : <SkeletonText paragraph lineCount={3} />
        ) : items.length === 0 ? (
          <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">고를 수 있는 운영 배포가 없습니다. GitHub에서 운영 환경에 배포하면 여기에 나타납니다.</p>
        ) : (
          <RadioButtonGroup legendText="운영 배포 (최근 순)" name="release-choice" orientation="vertical" valueSelected={choice} onChange={(value) => setChoice(String(value))}>
            {items.map((record) => (
              <RadioButton
                key={record.id}
                id={`release-${record.id}`}
                value={record.id}
                labelText={`${recordName(record)} · ${record.environment ?? "—"} · ${dateTime(record.occurredAt)}${record.commitSha ? ` · ${shortSha(record.commitSha)}` : ""}${record.id === current ? " (지금 지정)" : ""}`}
              />
            ))}
          </RadioButtonGroup>
        )}
      </div>
    </Modal>
  );
}

/** 주기 운영 반영 단계 줄에 붙는 지정 내용. */
export function ReleaseText({ release }: { release: CycleRelease }) {
  if (!release) return null;
  const record = release.deployment;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        근거 배포 <Ext href={record.url}>{recordName(record)}</Ext> ({record.environment ?? "—"}, {dateTime(record.occurredAt)}) · 지정 {release.setBy.name} {dateTime(release.setAt)}
      </span>
      {release.valid ? null : (
        <Tag size="sm" type="red">
          롤백되어 무효
        </Tag>
      )}
    </span>
  );
}

// ── 프로젝트 GitHub 연동 설정(API 명세 19.1) ────────────────────

type GithubProject = { id: string; canWrite: boolean; githubProjectId: string | null };

/** GitHub Project 지정. 프로젝트 쓰기 권한자만 바꾼다. 이슈 가져오기는 저장소 화면(SCR-48)에서 저장소마다 정한다. */
export function GithubSettings({ project, run }: { project: GithubProject; run: Run }) {
  const [projectInput, setProjectInput] = useState(project.githubProjectId ?? "");
  const [busy, setBusy] = useState(false);
  const editable = project.canWrite;
  const projectChanged = projectInput.trim() !== (project.githubProjectId ?? "");

  const saveProject = async () => {
    setBusy(true);
    const next = projectInput.trim() || null;
    await run(
      () => api("PUT", `/projects/${project.id}/github-project`, { body: { githubProjectId: next } }),
      (result) => {
        const queued = (result as { queued?: number } | undefined)?.queued ?? 0;
        return next ? `GitHub Project를 지정했습니다. 이미 연결된 이관 ${queued}건 등록 대기.` : "GitHub Project 지정을 풀었습니다. 이미 등록한 항목은 GitHub에 그대로 남습니다.";
      },
    );
    setBusy(false);
  };

  return (
    <section className="mt-6 border border-(--cds-border-subtle-00) p-4">
      <h2 className="mb-1 text-sm font-semibold">GitHub Project</h2>
      <p className="mb-3 text-xs text-(--cds-text-secondary)">
        지정하면 이 프로젝트 티켓의 이관이 GitHub 이슈와 연결될 때 그 이슈를 Project에 등록합니다. 저장소가 여럿이어도 Project는 하나입니다. 지정할 때 이미 연결된 이관도 등록하고, 실패했던 등록은 다시 시도합니다.
      </p>
      {editable ? (
        <div className="max-w-xl">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <TextInput id="gh-project-id" labelText="Project ID" maxLength={100} placeholder="PVT_…" value={projectInput} onChange={(e) => setProjectInput(e.target.value)} />
            </div>
            <Button size="md" kind="tertiary" disabled={busy || !projectChanged} onClick={() => void saveProject()}>
              저장
            </Button>
          </div>
          <p className="mt-1 text-xs text-(--cds-text-helper)">Project의 노드 ID(PVT_로 시작). 비우고 저장하면 지정을 풉니다.</p>
        </div>
      ) : (
        <p className="break-all font-mono text-sm">{project.githubProjectId ?? "지정 안 함"}</p>
      )}
    </section>
  );
}

/** 저장소 연결 하나의 이슈 가져오기 범위(API 명세 23.1). 관리자·프로젝트 담당자·그 저장소의 담당자가 바꾼다. */
export function IssueImportSettings({
  projectId,
  repository,
  current,
  editable,
  usable,
  run,
}: {
  projectId: string;
  repository: RepoRef;
  current: { mode: string; value: string | null };
  editable: boolean;
  usable: boolean;
  run: Run;
}) {
  const [mode, setMode] = useState(current.mode);
  const [value, setValue] = useState(current.value ?? "");
  const [busy, setBusy] = useState(false);
  const [valueError, setValueError] = useState("");
  const changed = mode !== current.mode || (mode !== "off" && value.trim() !== (current.value ?? ""));
  const blocked = mode !== "off" && !usable;

  const save = async () => {
    setValueError("");
    setBusy(true);
    try {
      await run(
        async () => {
          try {
            await api("PUT", `/projects/${projectId}/repositories/${repository.id}/issue-import`, { body: mode === "off" ? { mode } : { mode, value: value.trim() } });
          } catch (failure) {
            if (failure instanceof ApiFailure && failure.fieldCode("value") === "DUPLICATE") setValueError("같은 저장소를 쓰는 다른 프로젝트가 이미 이 범위로 가져옵니다.");
            else if (failure instanceof ApiFailure && failure.fieldCode("value")) setValueError("가져올 범위를 적어 주세요.");
            if (failure instanceof ApiFailure && failure.fieldCode("mode") === "NOT_ALLOWED") throw new ApiFailure(422, failure.code, "저장소를 지금 쓸 수 없어 가져오기를 켤 수 없습니다.");
            throw failure;
          }
        },
        mode === "off" ? "이슈 가져오기를 껐습니다. 이미 가져온 작업은 그대로 둡니다." : "이슈 가져오기를 저장했습니다. 범위 안의 열린 이슈를 곧 가져옵니다.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">이슈 가져오기</h3>
      <p className="mb-3 text-xs text-(--cds-text-secondary)">
        켜면 이 저장소에서 범위 안의 열린 이슈를 한 번 가져오고, 그 뒤로는 이슈가 생기거나 바뀔 때마다 가져옵니다. 가져온 작업은 할 일·백로그로 들어갑니다. PR, unknot이 만든 이슈, 이미 연결된 이슈는 가져오지 않습니다.
      </p>
      <p className="mb-3 text-sm">지금: {current.mode === "off" ? "가져오지 않음" : `${ISSUE_IMPORT_MODE_NAMES[current.mode] ?? current.mode} "${current.value ?? ""}"`}</p>
      {editable ? (
        <div className="flex max-w-xl flex-wrap items-end gap-2">
          <div className="w-36">
            <Select id="gh-import-mode" labelText="범위" value={mode} onChange={(e) => setMode(e.target.value)}>
              {Object.entries(ISSUE_IMPORT_MODE_NAMES).map(([key, text]) => (
                <SelectItem key={key} value={key} text={text} />
              ))}
            </Select>
          </div>
          {mode !== "off" ? (
            <div className="min-w-40 flex-1">
              <TextInput
                id="gh-import-value"
                labelText={mode === "label" ? "라벨 이름" : "마일스톤 제목"}
                maxLength={100}
                invalid={!!valueError}
                invalidText={valueError}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setValueError("");
                }}
              />
            </div>
          ) : null}
          <Button size="md" kind="tertiary" disabled={busy || !changed || blocked || (mode !== "off" && !value.trim())} onClick={() => void save()}>
            저장
          </Button>
        </div>
      ) : (
        <p className="text-xs text-(--cds-text-helper)">관리자, 프로젝트 담당자, 이 저장소의 담당자가 바꿀 수 있습니다.</p>
      )}
      {editable && blocked ? <p className="mt-2 text-xs text-app-danger-emphasis">저장소를 지금 쓸 수 없어 가져오기를 켤 수 없습니다.</p> : null}
    </div>
  );
}

/** 단계 근거 지정을 풀기 전에 확인한다. */
export function ClearReleaseModal({ cycleNumber, label, onClose, onSubmit }: { cycleNumber: number; label: string; onClose(): void; onSubmit(): Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      danger
      size="sm"
      modalHeading={`주기 ${cycleNumber} 근거 지정 해제 · ${label}`}
      primaryButtonText="지정 해제"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const ok = await onSubmit();
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <p className="text-sm">이 저장소에 지정한 운영 배포를 근거에서 뺍니다. 코드 변경 티켓이 없는 주기는 운영 반영 단계로 돌아갈 수 있습니다. 변경 이력에 남습니다.</p>
    </Modal>
  );
}

