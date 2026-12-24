"use client";

import { Button, InlineNotification, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  api, ApiFailure, CONFLICT_TEXT, dateTime, failureText, isConflict, ISSUE_STATE_NAMES, STATUS_NAMES, STATUS_TAGS, TASK_ISSUE_ORIGIN_NAMES, TASK_ISSUE_STATUS_NAMES,
  TASK_ISSUE_STATUS_TAGS, TASK_STATUS_NAMES, TRANSFER_STATUS_NAMES, TRANSFER_STATUS_TAGS,
} from "@/lib/api";
import { ResultToast } from "@/components/result-toast";
import { failureLine } from "@/lib/failure";
import { DeploymentHistory, IssueImportSettings, type RepoRef } from "../../deployments";
import { LastProduction, type RepoLink } from "../../repositories";
import { RepositoryReleases } from "./releases";

type ProjectHead = { id: string; name: string; canManage: boolean; repositories: RepoLink[] };
type TransferRow = {
  ticket: { id: string; number: number; title: string; status: string; assignee: { id: string; name: string } | null };
  transfer: { id: string; status: string; issue: { number: number; url: string | null; state: string | null } | null; pullRequests: { number: number; url: string; state: string }[]; updatedAt: string };
  deploy: { verified: boolean; rolledBack: boolean } | null;
};
type IssueRow = {
  task: { id: string; title: string; status: string; assignee: { id: string; name: string } | null; cycleId: string | null };
  issue: { id: string; status: string; origin: string; issueNumber: number | null; url: string | null; issueState: string | null; syncPausedReason: string | null };
};
type Page<T> = { items: T[]; nextCursor: string | null };
type Note = { kind: "success" | "error" | "warning"; text: string };
const TABS = ["transfers", "issues", "releases", "deployments", "settings"] as const;

/** SCR-48 저장소 화면(API 명세 23.2): 이관·작업 이슈·배포·설정을 저장소 하나로 본다. */
export function RepositoryPage({ projectId, repositoryId, initialTab = "transfers" }: { projectId: string; repositoryId: string; initialTab?: (typeof TABS)[number] }) {
  const [project, setProject] = useState<ProjectHead | null>(null);
  const [link, setLink] = useState<RepoLink | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [tab, setTab] = useState(TABS.indexOf(initialTab));

  const loaded = useRef(false);
  const turn = useRef(0);
  const running = useRef(false);

  // 한 번 읽은 뒤에는 다시 읽기가 실패해도 화면을 지우지 않고 알림만 띄운다. 없어진 저장소(404·403)만 화면을 대신한다.
  const reload = useCallback(() => {
    const mine = ++turn.current;
    return Promise.all([api<ProjectHead>("GET", `/projects/${projectId}`), api<RepoLink>("GET", `/projects/${projectId}/repositories/${repositoryId}`)]).then(
      ([p, l]) => {
        if (mine !== turn.current) return;
        loaded.current = true;
        setProject(p);
        setLink(l);
        setError(null);
      },
      (failure) => {
        if (mine !== turn.current) return;
        const gone = failure instanceof ApiFailure && (failure.status === 404 || failure.status === 403);
        if (!loaded.current || gone) setError(failure);
        else setNote({ kind: "warning", text: `최신 내용을 다시 읽지 못했습니다. ${failureText(failure)}` });
      },
    );
  }, [projectId, repositoryId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  // 한 번에 하나만 보낸다. 끝나기 전에 다시 누르면 버린다.
  const run = useCallback(
    async (action: () => Promise<unknown>, done: string | ((result: unknown) => string)) => {
      if (running.current) return false;
      running.current = true;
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
      } finally {
        running.current = false;
      }
    },
    [reload],
  );

  if (error) {
    const missing = error instanceof ApiFailure && error.status === 404;
    return (
      <div>
        <InlineNotification kind={missing ? "info" : "error"} lowContrast hideCloseButton title={missing ? "이 프로젝트에 연결된 저장소가 아닙니다." : failureText(error)} />
        <Link className="cds--link mt-4 inline-block" href={`/ops/projects/${projectId}`}>
          프로젝트로
        </Link>
      </div>
    );
  }
  if (!project || !link) return <SkeletonText paragraph lineCount={8} />;
  const repo: RepoRef = { id: link.repository.id, label: link.label, fullName: link.repository.fullName };
  const removed = !!link.removedAt;

  return (
    <article>
      <Link className="cds--link text-sm" href={`/ops/projects/${projectId}`}>
        ← {project.name}
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{link.label}</h1>
            {link.isDefault ? <Tag type="blue">기본 저장소</Tag> : null}
            {removed ? <Tag type="gray">뺀 연결</Tag> : link.usable ? <Tag type="green">사용 가능</Tag> : <Tag type="red">사용 불가</Tag>}
          </div>
          <a className="cds--link mt-1 inline-block break-all font-mono text-sm" href={`https://github.com/${link.repository.fullName}`} target="_blank" rel="noreferrer">
            {link.repository.fullName}
          </a>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-(--cds-text-secondary)">담당자</dt>
          <dd>{link.owners.map((o) => o.name).join(", ") || "—"}</dd>
          <dt className="text-(--cds-text-secondary)">마지막 운영 배포</dt>
          <dd>
            <LastProduction record={link.lastProduction} />
          </dd>
        </dl>
      </div>
      {removed ? <InlineNotification className="mt-4" kind="info" lowContrast hideCloseButton title={`${dateTime(link.removedAt)}에 프로젝트에서 뺀 저장소입니다. 기록은 읽기만 할 수 있습니다.`} /> : null}
      {!removed && !link.usable ? (
        <InlineNotification className="mt-4" kind="warning" lowContrast hideCloseButton title="이 저장소를 지금 쓸 수 없습니다." subtitle="사용 허용 해제, 접근 끊김, 설치 중지 가운데 하나입니다. 관리자가 운영 설정의 외부 서비스 탭을 확인해야 합니다." />
      ) : null}
      <ResultToast notice={note} onDismiss={() => setNote(null)} />

      <RepoTabs
        tab={tab}
        setTab={setTab}
        counts={link.counts}
        transfers={<Transfers projectId={projectId} repositoryId={repositoryId} />}
        issues={<TaskIssues projectId={projectId} repositoryId={repositoryId} />}
        releases={<RepositoryReleases path={`/projects/${projectId}/repositories/${repositoryId}`} link={link} reloadRepository={reload} />}
        deployments={<DeploymentHistory projectId={projectId} repositories={[repo]} fixed={repo} />}
        settings={
          <IssueImportSettings key={link.version} projectId={projectId} repository={repo} current={link.issueImport} editable={link.can.includes("import")} usable={link.usable} run={run} />
        }
      />
    </article>
  );
}

function RepoTabs({
  tab,
  setTab,
  counts,
  transfers,
  issues,
  releases,
  deployments,
  settings,
}: {
  tab: number;
  setTab(index: number): void;
  counts: RepoLink["counts"];
  transfers: ReactNode;
  issues: ReactNode;
  releases: ReactNode;
  deployments: ReactNode;
  settings: ReactNode;
}) {
  const labels = [`이관 ${counts.pendingTransfers + counts.linkedTransfers}`, `작업 이슈 ${counts.openTaskIssues}`, "릴리스", "배포", "설정"];
  const panels = [transfers, issues, releases, deployments, settings];
  return (
    <div className="mt-6">
      <div role="tablist" aria-label="저장소 보기" className="flex overflow-x-auto border-b border-(--cds-border-subtle-00)">
        {labels.map((text, index) => (
          <button
            key={TABS[index]}
            type="button"
            role="tab"
            aria-selected={tab === index}
            className={`shrink-0 border-b-2 px-4 py-2 text-sm ${tab === index ? "border-(--cds-link-primary) font-semibold text-(--cds-text-primary)" : "border-transparent text-(--cds-text-secondary) hover:text-(--cds-text-primary)"}`}
            onClick={() => setTab(index)}
          >
            {text}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="mt-4">
        {panels[tab]}
      </div>
    </div>
  );
}

function usePaged<T>(path: string) {
  // 주소가 바뀌면 이전 주소의 쪽은 버린다(읽는 동안 비워 보인다).
  const [state, setState] = useState<{ path: string; page: Page<T> } | null>(null);
  const page = state?.path === path ? state.page : null;
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    api<Page<T>>("GET", path).then(
      (next) => {
        if (!live) return;
        setState({ path, page: next });
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [path]);
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<Page<T>>("GET", `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(page.nextCursor)}`);
      setState({ path, page: { items: [...page.items, ...next.items], nextCursor: next.nextCursor } });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  };
  return { page, error, more, loadMore };
}

function MoreButton({ show, busy, onClick }: { show: boolean; busy: boolean; onClick(): void }) {
  return show ? (
    <Button className="mt-3" size="md" kind="ghost" disabled={busy} onClick={onClick}>
      {busy ? "불러오는 중…" : "더 보기"}
    </Button>
  ) : null;
}

/** ① 이관: 이 저장소로 이관한 티켓. 진행 중인 것만 보거나 모두 본다. */
function Transfers({ projectId, repositoryId }: { projectId: string; repositoryId: string }) {
  const [activeOnly, setActiveOnly] = useState(true);
  const status = activeOnly ? "?status=queued,in_progress,needs_review,linked" : "";
  const { page, error, more, loadMore } = usePaged<TransferRow>(`/projects/${projectId}/repositories/${repositoryId}/transfers${status}`);
  return (
    <div>
      <div className="mb-3 flex items-center gap-2 text-sm">
        <Button size="sm" kind={activeOnly ? "primary" : "ghost"} onClick={() => setActiveOnly(true)}>
          진행 중·연결
        </Button>
        <Button size="sm" kind={activeOnly ? "ghost" : "primary"} onClick={() => setActiveOnly(false)}>
          전체
        </Button>
      </div>
      {error ? <InlineNotification className="mb-3" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={4} />
      ) : page.items.length === 0 ? (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">이 저장소로 이관한 티켓이 없습니다. 티켓 상세의 GitHub 개발 이관에서 이 저장소를 고르면 여기에 나타납니다.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table size="md" aria-label="이관된 티켓">
              <TableHead>
                <TableRow>
                  <TableHeader>티켓</TableHeader>
                  <TableHeader>티켓 상태</TableHeader>
                  <TableHeader>담당자</TableHeader>
                  <TableHeader>이관</TableHeader>
                  <TableHeader>이슈·PR</TableHeader>
                  <TableHeader>운영 반영</TableHeader>
                  <TableHeader>갱신</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {page.items.map(({ ticket, transfer, deploy }) => (
                  <TableRow key={transfer.id}>
                    <TableCell>
                      <Link className="cds--link" href={`/ops/tickets/${ticket.id}`}>
                        TKT-{ticket.number}
                      </Link>{" "}
                      <span className="break-words">{ticket.title}</span>
                    </TableCell>
                    <TableCell>
                      <Tag size="sm" type={STATUS_TAGS[ticket.status] ?? "gray"}>
                        {STATUS_NAMES[ticket.status] ?? ticket.status}
                      </Tag>
                    </TableCell>
                    <TableCell>{ticket.assignee?.name ?? "—"}</TableCell>
                    <TableCell>
                      <Tag size="sm" type={TRANSFER_STATUS_TAGS[transfer.status] ?? "gray"}>
                        {TRANSFER_STATUS_NAMES[transfer.status] ?? transfer.status}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      {transfer.issue ? (
                        <a className="cds--link" href={transfer.issue.url ?? undefined} target="_blank" rel="noreferrer">
                          #{transfer.issue.number}
                        </a>
                      ) : (
                        "—"
                      )}
                      {transfer.pullRequests.map((pr) => (
                        <a key={pr.number} className="cds--link ml-2 text-xs" href={pr.url} target="_blank" rel="noreferrer">
                          PR #{pr.number}
                        </a>
                      ))}
                    </TableCell>
                    <TableCell>
                      {!deploy ? (
                        "—"
                      ) : deploy.rolledBack ? (
                        <Tag size="sm" type="red">
                          반영 취소됨
                        </Tag>
                      ) : deploy.verified ? (
                        <Tag size="sm" type="green">
                          확인됨
                        </Tag>
                      ) : (
                        <Tag size="sm" type="gray">
                          확인 전
                        </Tag>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{dateTime(transfer.updatedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <MoreButton show={!!page.nextCursor} busy={more} onClick={() => void loadMore()} />
        </>
      )}
    </div>
  );
}

/** ② 작업 이슈: 이 저장소 이슈에 연결된 작업. */
function TaskIssues({ projectId, repositoryId }: { projectId: string; repositoryId: string }) {
  const { page, error, more, loadMore } = usePaged<IssueRow>(`/projects/${projectId}/repositories/${repositoryId}/task-issues`);
  return (
    <div>
      {error ? <InlineNotification className="mb-3" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={4} />
      ) : page.items.length === 0 ? (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">이 저장소 이슈에 연결된 작업이 없습니다. 작업 창에서 이 저장소를 골라 이슈를 만들거나, 설정 탭에서 이슈 가져오기를 켜세요.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table size="md" aria-label="연결된 작업 이슈">
              <TableHead>
                <TableRow>
                  <TableHeader>작업</TableHeader>
                  <TableHeader>작업 상태</TableHeader>
                  <TableHeader>담당자</TableHeader>
                  <TableHeader>연결</TableHeader>
                  <TableHeader>이슈</TableHeader>
                  <TableHeader>출처</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {page.items.map(({ task, issue }) => (
                  <TableRow key={issue.id}>
                    <TableCell>
                      <Link className="cds--link break-words" href={`/ops/projects/${projectId}?task=${task.id}`}>
                        {task.title}
                      </Link>
                      {task.cycleId ? null : <span className="ml-2 text-xs text-(--cds-text-helper)">백로그</span>}
                    </TableCell>
                    <TableCell>{TASK_STATUS_NAMES[task.status] ?? task.status}</TableCell>
                    <TableCell>{task.assignee?.name ?? "—"}</TableCell>
                    <TableCell>
                      <Tag size="sm" type={TASK_ISSUE_STATUS_TAGS[issue.status] ?? "gray"}>
                        {TASK_ISSUE_STATUS_NAMES[issue.status] ?? issue.status}
                      </Tag>
                      {issue.syncPausedReason ? <span className="ml-1 text-xs text-app-danger-emphasis">동기화 멈춤</span> : null}
                    </TableCell>
                    <TableCell>
                      {issue.issueNumber ? (
                        <a className="cds--link" href={issue.url ?? undefined} target="_blank" rel="noreferrer">
                          #{issue.issueNumber}
                        </a>
                      ) : (
                        "—"
                      )}
                      {issue.issueState ? <span className="ml-1 text-xs text-(--cds-text-secondary)">{ISSUE_STATE_NAMES[issue.issueState] ?? issue.issueState}</span> : null}
                    </TableCell>
                    <TableCell className="text-xs">{TASK_ISSUE_ORIGIN_NAMES[issue.origin] ?? issue.origin}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <MoreButton show={!!page.nextCursor} busy={more} onClick={() => void loadMore()} />
        </>
      )}
    </div>
  );
}
