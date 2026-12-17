"use client";

import { Button, InlineNotification, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, dateTime, failureText, shortSha } from "@/lib/api";
import { PROJECT_ENVIRONMENTS, PROJECT_ENVIRONMENT_LABELS, type EnvironmentDeployment, type ProjectDeploymentOverview } from "@/lib/project-deployment-overview";

function EnvironmentCell({ cell, showNotes, releasePath }: { cell: EnvironmentDeployment; showNotes: boolean; releasePath: string }) {
  const { configuredBranch, current, latest, releaseNotes } = cell;
  const ref = current?.ref?.replace(/^refs\/(heads|tags)\//, "");
  const refLabel = current?.ref?.startsWith("refs/heads/") ? "브랜치" : current?.ref?.startsWith("refs/tags/") ? "태그" : "참조";
  return (
    <div className="grid min-w-44 gap-2 py-2 text-sm">
      {current ? (
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <Tag size="sm" type={current.kind === "rollback" ? "warm-gray" : "green"}>
              {current.kind === "rollback" ? "롤백 성공" : "배포 성공"}
            </Tag>
            {current.environment ? <span className="break-all text-xs text-(--cds-text-secondary)">{current.environment}</span> : null}
          </div>
          <div className="break-all">
            {ref ? <><span className="mr-1 text-xs text-(--cds-text-secondary)">{refLabel}</span><code className="font-semibold" title={current.ref ?? undefined}>{ref}</code></> : null}
            {current.version && current.version !== ref ? <span className={ref ? "ml-2 text-xs" : "font-medium"}>버전 {current.version}</span> : null}
            {!ref && !current.version ? <span className="text-(--cds-text-secondary)">배포 참조 미수신</span> : null}
          </div>
          <div className="text-xs text-(--cds-text-secondary)">
            {current.commitSha ? <code title={current.commitSha}>{shortSha(current.commitSha)} · </code> : null}
            {dateTime(current.occurredAt)}
          </div>
        </div>
      ) : <p className="text-(--cds-text-secondary)">확인된 배포 없음</p>}

      {configuredBranch ? <p className="text-xs text-(--cds-text-secondary)">설정 브랜치 <code className="break-all">{configuredBranch}</code></p> : null}
      {latest?.result === "failure" ? (
        <div className="flex flex-wrap items-center gap-1">
          <Tag size="sm" type="red">{latest.kind === "rollback" ? "최근 롤백 실패" : "최근 배포 실패"}</Tag>
          <span className="text-xs text-(--cds-text-secondary)">{dateTime(latest.occurredAt)}</span>
        </div>
      ) : null}
      {latest?.rolledBackAt ? <p className="text-xs text-app-danger-emphasis">최근 배포 롤백 · {dateTime(latest.rolledBackAt)}</p> : null}

      {showNotes && current ? (
        <div className="grid gap-2">
          {releaseNotes.length ? releaseNotes.map((note) => (
            <details key={note.id} className="rounded-sm border border-(--cds-border-subtle-00) px-2 py-1.5">
              <summary className="cursor-pointer break-words font-medium">릴리스 노트 · {note.name}</summary>
              <p className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words bg-app-surface-muted p-2">{note.notes || "작성한 노트가 없습니다."}</p>
            </details>
          )) : <p className="text-xs text-(--cds-text-secondary)">연결된 릴리스 노트 없음</p>}
          <Link className="cds--link text-xs" href={releasePath}>릴리스 노트 관리</Link>
        </div>
      ) : null}
    </div>
  );
}

export function DeploymentOverview({ projectId }: { projectId: string }) {
  const [overview, setOverview] = useState<ProjectDeploymentOverview>();
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    api<ProjectDeploymentOverview>("GET", `/projects/${projectId}/deployment-overview`).then(
      (result) => { if (active) { setOverview(result); setFailure(""); } },
      (error) => { if (active) setFailure(failureText(error)); },
    );
    return () => { active = false; };
  }, [projectId, attempt]);

  return (
    <section aria-labelledby="deployment-overview-heading" className="mb-8">
      <h2 id="deployment-overview-heading" className="mb-2 text-lg font-semibold">환경별 배포 현황</h2>
      {failure ? (
        <div className="flex flex-wrap items-center gap-2">
          <InlineNotification kind="error" lowContrast hideCloseButton title={failure} />
          <Button kind="ghost" size="sm" onClick={() => { setFailure(""); setAttempt((value) => value + 1); }}>다시 불러오기</Button>
        </div>
      ) : !overview ? <SkeletonText paragraph lineCount={3} /> : !overview.items.length ? (
        <p className="text-sm text-(--cds-text-secondary)">연결한 저장소가 없습니다.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table size="md" aria-label="환경별 배포 현황" className="min-w-[46rem]">
            <TableHead>
              <TableRow>
                <TableHeader>저장소</TableHeader>
                {PROJECT_ENVIRONMENTS.map((environment) => <TableHeader key={environment}>{PROJECT_ENVIRONMENT_LABELS[environment]}</TableHeader>)}
              </TableRow>
            </TableHead>
            <TableBody>
              {overview.items.map(({ repository, environments }) => {
                const releasePath = `/ops/projects/${projectId}/repositories/${repository.id}?tab=releases`;
                return (
                  <TableRow key={repository.id}>
                    <TableCell>
                      <Link className="cds--link font-semibold" href={releasePath}>{repository.label}</Link>
                      <p className="break-all text-xs text-(--cds-text-helper)">{repository.fullName}</p>
                    </TableCell>
                    {PROJECT_ENVIRONMENTS.map((environment) => (
                      <TableCell key={environment} className="align-top">
                        <EnvironmentCell cell={environments[environment]} showNotes={environment !== "dev"} releasePath={releasePath} />
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
