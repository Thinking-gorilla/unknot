"use client";

import { Button, SkeletonText, Tag } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { WorkAccounts } from "@/app/(app)/account/work-accounts";
import { JiraKeysModal } from "@/components/jira-keys-modal";
import { LoadError } from "@/components/list-state";
import { api, failureText } from "@/lib/api";
import { githubBlocked, jiraBlocked, type Blocked, type ProjectConnections } from "@/lib/project-connections";

/** 막힌 단계를 풀 사람과 할 일. */
function NextStep({ blocked, isAdmin }: { blocked: Blocked; isAdmin: boolean }) {
  if (blocked.by === "me") return <a className="cds--link" href="#work-accounts">아래 업무 계정에서 연결</a>;
  if (blocked.by === "owner") return <>프로젝트 담당자가 아래 저장소 추가에서 연결합니다.</>;
  if (!isAdmin) return <>관리자에게 설정을 요청해 주세요.</>;
  return blocked.by === "keys" ? <>아래에서 Jira 키를 골라 주세요.</> : <Link className="cds--link" href="/admin/settings?tab=services">운영 설정의 외부 서비스 열기</Link>;
}

/** SCR-22 연동 탭(화면 설계 24장). 저장소 영역은 children 으로 받는다. */
export function Connections({ project, isAdmin, linked, children }: { project: { id: string; name: string }; isAdmin: boolean; /** 저장소를 더하거나 빼면 상태를 다시 읽는다. */ linked: number; children: ReactNode }) {
  const [view, setView] = useState<ProjectConnections | null>(null);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const load = useCallback(() => api<ProjectConnections>("GET", `/projects/${project.id}/connections`).then((next) => {
    setView(next);
    setError("");
  }, (failure) => setError(failureText(failure))), [project.id]);
  useEffect(() => void load(), [load, linked]);

  return (
    <>
      <section className="mt-6" aria-label="연동 상태">
        {error ? <LoadError text={error} onRetry={() => void load()} /> : null}
        {view ? (
          <ul className="border border-(--cds-border-subtle-00) text-sm">
            {([["GitHub", githubBlocked(view)], ["Jira", jiraBlocked(view)]] as const).map(([name, blocked]) => (
              <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 not-first:border-t not-first:border-(--cds-border-subtle-00)">
                <strong className="w-16">{name}</strong>
                <Tag size="sm" type={blocked ? (blocked.by === "me" ? "blue" : "red") : "green"}>{blocked ? (blocked.by === "me" ? "내 연결 필요" : "설정 필요") : "사용 가능"}</Tag>
                {blocked ? <span>{blocked.text} <NextStep blocked={blocked} isAdmin={isAdmin} /></span> : null}
              </li>
            ))}
          </ul>
        ) : error ? null : <SkeletonText paragraph lineCount={2} />}
        {view && !view.me.member ? <p className="mt-3 text-sm">이 프로젝트의 구성원이 아니라 내 업무에는 이 프로젝트의 이슈가 모이지 않습니다. 프로젝트 담당자가 <strong>구성원 편집</strong>에서 추가할 수 있습니다.</p> : null}
      </section>

      {children}

      {view ? (
        <section className="mb-8 mt-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">Jira</h2>
              <p className="text-xs text-(--cds-text-secondary)">고른 Jira 프로젝트의 이슈만 가져오고, 공수와 댓글을 남길 수 있습니다.{isAdmin ? "" : " 키는 관리자가 바꿉니다."}</p>
            </div>
            {isAdmin ? <Button size="md" kind="tertiary" disabled={!view.jira.site} onClick={() => setPicking(true)}>Jira 키 고르기</Button> : null}
          </div>
          <dl className="flex flex-wrap gap-x-10 gap-y-2 border border-(--cds-border-subtle-00) p-4 text-sm">
            <div><dt className="text-xs text-(--cds-text-helper)">사이트</dt><dd>{view.jira.site?.replace("https://", "") ?? "연결 안 됨"}</dd></div>
            <div><dt className="text-xs text-(--cds-text-helper)">Jira 키</dt><dd>{view.jira.keys.join(", ") || "없음"}{view.jira.source === "env" ? " (환경 파일 값)" : ""}</dd></div>
          </dl>
        </section>
      ) : null}

      <WorkAccounts onChange={() => void load()} />
      {picking && view ? <JiraKeysModal project={{ ...project, keys: view.jira.keys }} onClose={() => setPicking(false)} onSaved={() => { setPicking(false); void load(); }} /> : null}
    </>
  );
}
