"use client";

import { Button, InlineNotification, Select, SelectItem, Stack, Tag, TextArea } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Panel, ReasonModal, type BaseDetail } from "@/components/ticket-detail";
import { failureLine } from "@/lib/failure";
import { usePolling } from "@/lib/use-visible";
import { api, ApiFailure, dateTime, newKey, TYPE_NAMES } from "@/lib/api";
import { ANALYSIS_CATEGORY_NAMES, type AnalysisDraft, type AnalysisIssue, type AnalysisView } from "@/lib/ticket-analysis";

// ── 응답 모양(서버 getTriage, API 명세 16.1) ─────────────────────

type Team = { id: string; name: string } | null;
type Issue = AnalysisIssue & { linkedTicket: { id: string; number: string } | null };
type Analysis = Omit<AnalysisView, "issues"> & { issues: Issue[] };
type TriageRun = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  model: string | null;
  recommendation: { type: string; team: Team; confidence: number; rationale: string | null } | null;
  redactions: number | Record<string, number> | null;
  error: string | null;
  requestedBy: { name: string } | null;
  createdAt: string;
  finishedAt: string | null;
  analysis: Analysis | null;
};
type TriageDecision = { id: string; action: "accept" | "modify"; runId: string | null; before: { type: string; team: Team }; after: { type: string; team: Team }; reason: string; decidedBy: { name: string }; createdAt: string };
type RoutingDecision = { id: string; repository: string; reason: string | null; runId: string; decidedBy: string; at: string };
type TriageView = { enabled: boolean; current: { type: string; team: Team }; runs: TriageRun[]; decisions: TriageDecision[]; routingDecisions: RoutingDecision[] };

const RUN_STATUS: Record<string, [string, "blue" | "purple" | "green" | "red"]> = {
  queued: ["추천 대기", "blue"],
  running: ["추천 중", "purple"],
  succeeded: ["추천 완료", "green"],
  failed: ["추천 실패", "red"],
};
const ACTION_NAMES: Record<string, string> = { accept: "추천 수락", modify: "고쳐서 적용" };
const POLL_MS = 3000;

const classText = (value: { type: string; team: Team }) => `${TYPE_NAMES[value.type] ?? value.type} · ${value.team?.name ?? "팀 없음"}`;
const redactionCount = (value: TriageRun["redactions"]) => (typeof value === "number" ? value : value ? Object.values(value).reduce((a, b) => a + b, 0) : 0);

type Run = (action: () => Promise<BaseDetail | void>, done?: string) => Promise<boolean>;

/**
 * SCR-12의 "AI 분류 추천"(API 명세 16.1, 코드·상태 정의서 12장). 추천은 참고값이고,
 * 담당자가 수락하거나 고쳐서 적용할 때만 티켓의 유형·팀이 바뀐다. 결정에는 사유가 필요하다.
 */
export function TriagePanel({ ticket, teams, run, hasProject, hasPrimary, eligibleRepositories, onDraft, onLinked }: {
  ticket: BaseDetail;
  teams: { id: string; name: string }[];
  run: Run;
  hasProject: boolean;
  hasPrimary: boolean;
  eligibleRepositories: string[];
  onDraft(draft: AnalysisDraft): void;
  onLinked(): Promise<unknown>;
}) {
  const [view, setView] = useState<TriageView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [requestError, setRequestError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [deciding, setDeciding] = useState<"accept" | "modify" | null>(null);
  const [linking, setLinking] = useState<{ runId: string; issue: Issue } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const runKey = useRef("");

  const load = useCallback(
    () =>
      api<TriageView>("GET", `/tickets/${ticket.id}/triage`).then(
        (next) => {
          setView(next);
          setLoadError("");
        },
        (failure) => setLoadError(failureLine(failure)),
      ),
    [ticket.id],
  );
  // 분류가 바뀌면(다른 사람의 결정, PATCH) 현재 값도 다시 읽는다.
  useEffect(() => {
    void load();
  }, [load, ticket.version]);

  const latest = view?.runs[0] ?? null;
  const moving = latest?.status === "queued" || latest?.status === "running";
  // 추천이 끝날 때까지 몇 초마다 다시 읽는다.
  // 가려진 탭에서는 쉬고, 다시 보이면 바로 읽는다.
  usePolling(() => void load(), moving ? POLL_MS : null);

  async function requestRun() {
    setRequesting(true);
    setRequestError("");
    // 응답을 못 받고 다시 눌러도 같은 실행을 받도록 성공할 때까지 같은 키를 쓴다.
    runKey.current ||= newKey();
    try {
      await api("POST", `/tickets/${ticket.id}/triage/runs`, { idempotencyKey: runKey.current });
      runKey.current = "";
      await load();
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "IDEMPOTENCY_CONFLICT") runKey.current = "";
      setRequestError(failureLine(failure));
      if (failure instanceof ApiFailure && failure.code === "AI_TRIAGE_DISABLED") void load();
    } finally {
      setRequesting(false);
    }
  }

  if (!view) return <Panel title="AI 티켓 분석">{loadError ? <p className="text-sm text-app-danger">{loadError}</p> : <p className="text-sm text-(--cds-text-secondary)">불러오는 중…</p>}</Panel>;
  const editable = ticket.can.includes("edit");
  const recommendation = latest?.status === "succeeded" && latest.analysis?.current !== false ? latest.recommendation : null;
  const analyzed = view.runs.find((entry) => entry.analysis);
  const analysis = analyzed?.analysis;
  const priorRuns = view.runs.filter((entry) => entry.id !== analyzed?.id && entry.analysis);
  const runTimes = new Map(view.runs.map((entry) => [entry.id, dateTime(entry.createdAt)]));

  return (
    <Panel
      title="AI 티켓 분석"
      actions={
        view.enabled && editable ? (
          <Button size="sm" kind="ghost" disabled={requesting || moving} onClick={() => void requestRun()}>
            {latest ? "다시 분석" : "분석 요청"}
          </Button>
        ) : null
      }
    >
      <Stack gap={4}>
        {!view.enabled ? <p className="text-xs text-(--cds-text-secondary)">이 티켓에는 AI 추천을 쓰지 않습니다. 서버에 AI 설정이 없거나, 고객사 설정에서 껐거나, 고객사가 없는 티켓입니다.</p> : null}
        {requestError ? <InlineNotification kind="error" lowContrast title={requestError} onCloseButtonClick={() => setRequestError("")} /> : null}
        <p className="text-xs text-(--cds-text-secondary)">지금 분류: {classText(view.current)}</p>

        {latest ? (
          <div className="text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Tag size="sm" type={RUN_STATUS[latest.status]?.[1] ?? "gray"}>
                {RUN_STATUS[latest.status]?.[0] ?? latest.status}
              </Tag>
              <span className="text-xs text-(--cds-text-secondary)">
                {latest.requestedBy ? latest.requestedBy.name : "접수 때 자동"} · {dateTime(latest.createdAt)}
              </span>
            </div>
            {moving ? (
              <p className="mt-2 text-xs text-(--cds-text-secondary)">
                추천을 기다리는 중입니다. 몇 초마다 다시 확인합니다.{" "}
                <button type="button" className="cds--link" onClick={() => void load()}>
                  지금 확인
                </button>
              </p>
            ) : null}
            {latest.status === "failed" ? <p className="mt-2 text-xs text-app-danger">{latest.error ?? "추천하지 못했습니다."} 수동으로 분류하면 됩니다.</p> : null}
            {recommendation ? (
              <div className="mt-2 border border-app-border bg-app-surface p-3">
                <p className="text-xs text-(--cds-text-secondary)">참고값 · 수락하거나 고쳐 적용하기 전에는 티켓이 바뀌지 않습니다.</p>
                <dl className="mt-1">
                  <div className="py-0.5">
                    <dt className="inline text-xs text-(--cds-text-secondary)">유형 </dt>
                    <dd className="inline">{TYPE_NAMES[recommendation.type] ?? recommendation.type}</dd>
                  </div>
                  <div className="py-0.5">
                    <dt className="inline text-xs text-(--cds-text-secondary)">팀 </dt>
                    <dd className="inline">{recommendation.team?.name ?? "추천 없음"}</dd>
                  </div>
                  <div className="py-0.5">
                    <dt className="inline text-xs text-(--cds-text-secondary)">신뢰도 </dt>
                    <dd className="inline tabular-nums">{Math.round(recommendation.confidence * 100)}%</dd>
                  </div>
                </dl>
                {recommendation.rationale ? <p className="mt-1 whitespace-pre-wrap break-words text-xs">{recommendation.rationale}</p> : null}
                {redactionCount(latest.redactions) ? <p className="mt-1 text-xs text-(--cds-text-secondary)">보내기 전에 개인정보 {redactionCount(latest.redactions)}건을 가렸습니다.</p> : null}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-(--cds-text-secondary)">아직 추천이 없습니다.</p>
        )}

        {analysis && analyzed ? (
          <AnalysisSummary
            analysis={analysis}
            actionable={analysis.current && view.enabled && analyzed.id === latest?.id}
            hasProject={hasProject}
            ticketId={ticket.id}
            canRelate={editable && !hasPrimary && ticket.status !== "resolved" && ticket.status !== "closed"}
            eligibleRepositories={ticket.can.includes("transfer") ? eligibleRepositories : []}
            onDraft={(repositoryId, draft) => onDraft({ ...draft, repositoryId, runId: analyzed.id })}
            onLink={(issue) => setLinking({ issue, runId: analyzed.id })}
          />
        ) : null}

        {editable && (recommendation || view.enabled) ? (
          <div className="flex flex-wrap gap-2">
            {recommendation ? (
              <Button size="sm" onClick={() => setDeciding("accept")}>
                수락
              </Button>
            ) : null}
            <Button size="sm" kind="tertiary" onClick={() => setDeciding("modify")}>
              수정
            </Button>
          </div>
        ) : null}
        {view.routingDecisions.length || priorRuns.length ? (
          <div>
            <Button size="sm" kind="ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
              {historyOpen ? "분석·저장소 결정 기록 접기" : "분석·저장소 결정 기록 보기"}
            </Button>
            {historyOpen ? (
              <ul className="space-y-2 p-2 text-sm">
                {view.routingDecisions.map((decision) => (
                  <li key={decision.id} className="border-b border-app-border py-2">
                    <p className="break-words font-semibold">{decision.repository}</p>
                    {decision.reason ? <p className="whitespace-pre-wrap break-words">{decision.reason}</p> : null}
                    <p className="text-xs text-(--cds-text-secondary)">{decision.decidedBy} · {dateTime(decision.at)}{runTimes.has(decision.runId) ? ` · 분석 ${runTimes.get(decision.runId)}` : ""}</p>
                  </li>
                ))}
                {priorRuns.map((entry) => entry.analysis ? (
                  <li key={entry.id} className="border-b border-app-border py-2">
                    <details>
                      <summary className="cursor-pointer">{dateTime(entry.createdAt)} · {ANALYSIS_CATEGORY_NAMES[entry.analysis.category]}</summary>
                      <AnalysisSummary analysis={entry.analysis} />
                    </details>
                  </li>
                ) : null)}
              </ul>
            ) : null}
          </div>
        ) : null}

        {view.decisions.length ? (
          <div>
            <h3 className="mb-1 text-xs font-semibold">결정 기록</h3>
            <ul className="text-xs">
              {view.decisions.map((decision) => (
                <li key={decision.id} className="border-b border-(--cds-border-subtle-00) py-1.5">
                  <p>
                    <span className="font-semibold">{ACTION_NAMES[decision.action] ?? decision.action}</span> · {classText(decision.before)} → {classText(decision.after)}
                  </p>
                  <p className="break-words text-app-emphasis">{decision.reason}</p>
                  <p className="text-(--cds-text-secondary)">
                    {decision.decidedBy.name} · {dateTime(decision.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Stack>

      {deciding ? (
        <DecisionModal
          key={deciding}
          action={deciding}
          current={view.current}
          recommendation={recommendation}
          teams={teams}
          onClose={() => setDeciding(null)}
          onSubmit={async (body, done) => {
            const ok = await run(
              () => api<BaseDetail>("POST", `/tickets/${ticket.id}/triage/decisions`, { body: { expectedVersion: ticket.version, action: deciding, ...(latest ? { runId: latest.id } : {}), ...body } }),
              done,
            );
            await load();
            if (ok) setDeciding(null);
            return ok;
          }}
        />
      ) : null}
      {linking ? (
        <ReasonModal
          open
          heading={linking.issue.linkedTicket ? "대표 티켓으로 연결" : "기존 GitHub 이슈 연결"}
          helper={linking.issue.linkedTicket
            ? `이 티켓을 ${linking.issue.linkedTicket.number}의 중복 티켓으로 연결합니다. 이후 개발 이슈는 대표 티켓에서 관리합니다.`
            : `${linking.issue.repository} #${linking.issue.number}을(를) 이 티켓에 연결합니다.`}
          submitText="연결"
          onClose={() => setLinking(null)}
          onSubmit={async () => {
            const { issue, runId } = linking;
            const ok = await run(async () => {
              if (issue.linkedTicket) {
                await api("POST", `/tickets/${ticket.id}/relations`, { body: { kind: "duplicate", targetId: issue.linkedTicket.id } });
              } else {
                await api("POST", `/tickets/${ticket.id}/github-transfers/link-analysis-issue`, {
                  body: { expectedVersion: ticket.version, runId, repositoryId: issue.repositoryId, issueNumber: issue.number },
                });
              }
            }, issue.linkedTicket ? "대표 티켓에 연결했습니다." : "기존 GitHub 이슈를 연결했습니다.");
            if (ok) {
              setLinking(null);
              await Promise.all([load(), onLinked()]);
            }
            return ok;
          }}
        />
      ) : null}
    </Panel>
  );
}

function AnalysisSummary({ analysis, actionable, hasProject, ticketId, canRelate, eligibleRepositories = [], onDraft, onLink }: {
  analysis: Analysis;
  actionable?: boolean;
  hasProject?: boolean;
  ticketId?: string;
  canRelate?: boolean;
  eligibleRepositories?: string[];
  onDraft?(repositoryId: string, draft: NonNullable<Analysis["draft"]>): void;
  onLink?(issue: Issue): void;
}) {
  const draft = analysis.draft;
  return (
    <div className="space-y-4 py-2 text-sm">
      <Tag size="sm" type="blue">{ANALYSIS_CATEGORY_NAMES[analysis.category]}</Tag>
      {ticketId && !analysis.current ? <p className="text-(--cds-text-secondary)">티켓 내용이나 프로젝트가 바뀌었습니다. 현재 내용으로 다시 분석하세요.</p> : null}
      <dl className="space-y-2">
        <div><dt className="font-semibold">원인 추정</dt><dd className="whitespace-pre-wrap break-words">{analysis.cause}</dd></div>
        <div><dt className="font-semibold">권장 해결 방법</dt><dd className="whitespace-pre-wrap break-words">{analysis.solution}</dd></div>
        {analysis.question ? <div><dt className="font-semibold">요청자에게 확인할 내용</dt><dd className="whitespace-pre-wrap break-words">{analysis.question}</dd></div> : null}
      </dl>
      {analysis.checks.length ? (
        <div>
          <h3 className="font-semibold">확인할 항목</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5">{analysis.checks.map((item, index) => <li key={index} className="break-words">{item}</li>)}</ul>
        </div>
      ) : null}
      {analysis.references.length ? (
        <div>
          <h3 className="font-semibold">관련 지식 문서</h3>
          <ul className="mt-1 space-y-1">
            {analysis.references.map((item) => <li key={item.slug}><Link className="cds--link break-words" href={`/portal/faq/${encodeURIComponent(item.slug)}`}>{item.title}</Link></li>)}
          </ul>
        </div>
      ) : null}
      {ticketId && !hasProject ? <p className="text-(--cds-text-secondary)">분류·배정에서 프로젝트를 연결하면 저장소 분석이 이어집니다.</p> : null}
      {analysis.repositories.length ? (
        <div>
          <h3 className="font-semibold">추천 저장소</h3>
          <ul className="mt-1 divide-y divide-app-border">
            {analysis.repositories.map((repo) => (
              <li key={repo.id} className="space-y-1 py-2">
                <p className="break-words"><span className="font-semibold">{repo.label}</span> · {repo.fullName} · {repo.role === "primary" ? "우선 확인" : "함께 확인"}</p>
                <p className="whitespace-pre-wrap break-words">{repo.reason}</p>
                {actionable && draft && eligibleRepositories.includes(repo.id) ? (
                  <Button size="sm" kind="tertiary" onClick={() => onDraft?.(repo.id, draft)}>{repo.label} 이슈 초안 검토</Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {hasProject && !analysis.repositories.length ? <p className="text-(--cds-text-secondary)">추천할 만한 저장소 근거가 부족합니다.</p> : null}
      {analysis.issues.length || analysis.issueLookupIncomplete ? (
        <div>
          <h3 className="font-semibold">최근 열린 이슈에서 확인한 후보</h3>
          {analysis.issueLookupIncomplete ? <p className="text-xs text-(--cds-text-secondary)">일부 저장소의 열린 이슈를 조회하지 못했습니다.</p> : null}
          <ul className="mt-1 divide-y divide-app-border">
            {analysis.issues.map((issue) => (
              <li key={`${issue.repositoryId}:${issue.number}`} className="space-y-1 py-2">
                <a className="cds--link break-words" href={issue.url} target="_blank" rel="noreferrer">{issue.repository} #{issue.number} · {issue.title}</a>
                {issue.linkedTicket ? (
                  <div>
                    {issue.linkedTicket.id === ticketId ? <p className="text-(--cds-text-secondary)">이 티켓에 연결됨</p> : (
                      <>
                        <Link className="cds--link mr-2" href={`/ops/tickets/${issue.linkedTicket.id}`}>연결된 티켓 {issue.linkedTicket.number}</Link>
                        {actionable && canRelate ? <Button size="sm" kind="ghost" onClick={() => onLink?.(issue)}>대표 티켓으로 연결</Button> : null}
                      </>
                    )}
                  </div>
                ) : actionable && eligibleRepositories.includes(issue.repositoryId) ? (
                  <div><Button size="sm" kind="tertiary" onClick={() => onLink?.(issue)}>기존 이슈 연결</Button></div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function DecisionModal({
  action,
  current,
  recommendation,
  teams,
  onClose,
  onSubmit,
}: {
  action: "accept" | "modify";
  current: { type: string; team: Team };
  recommendation: TriageRun["recommendation"];
  teams: { id: string; name: string }[];
  onClose(): void;
  onSubmit(body: Record<string, unknown>, done: string): Promise<boolean>;
}) {
  const [type, setType] = useState(recommendation?.type ?? current.type);
  const [teamId, setTeamId] = useState(recommendation?.team?.id ?? current.team?.id ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // 지금 팀이 선택지에 없으면(비활성 등) 그대로 보여 준다.
  const choices = current.team && !teams.some((t) => t.id === current.team!.id) ? [...teams, current.team] : teams;
  const typeChanged = type !== current.type;
  const teamChanged = teamId !== (current.team?.id ?? "");
  const accept = action === "accept";
  const ready = !!reason.trim() && (accept || typeChanged || teamChanged);

  return (
    <Modal
      open
      modalHeading={accept ? "AI 추천 수락" : "분류 고쳐 적용"}
      primaryButtonText={accept ? "수락" : "적용"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !ready}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        const body = accept ? { reason: reason.trim() } : { reason: reason.trim(), ...(typeChanged ? { type } : {}), ...(teamChanged ? { teamId: teamId || null } : {}) };
        await onSubmit(body, accept ? "AI 추천을 수락해 분류를 바꿨습니다." : "분류를 고쳐 적용했습니다.");
        setBusy(false);
      }}
    >
      <Stack gap={5}>
        {accept && recommendation ? (
          <p className="text-sm">
            {classText(current)} → <span className="font-semibold">{TYPE_NAMES[recommendation.type] ?? recommendation.type}</span>
            {recommendation.team ? (
              <>
                {" · "}
                <span className="font-semibold">{recommendation.team.name}</span>
              </>
            ) : (
              " · 팀은 그대로"
            )}
            로 바꿉니다. 팀을 바꾸면 그 팀 구성원이 아닌 담당자는 비워집니다.
          </p>
        ) : (
          <>
            <p className="text-sm">추천을 참고해 유형이나 팀을 고릅니다. 팀을 바꾸면 그 팀 구성원이 아닌 담당자는 비워집니다.</p>
            <Select id="triage-type" labelText="유형" value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(TYPE_NAMES).map(([code, name]) => (
                <SelectItem key={code} value={code} text={`${name}${code === current.type ? " (지금)" : ""}`} />
              ))}
            </Select>
            <Select id="triage-team" labelText="담당 팀" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              <SelectItem value="" text="팀 없음" />
              {choices.map((team) => (
                <SelectItem key={team.id} value={team.id} text={`${team.name}${team.id === current.team?.id ? " (지금)" : ""}`} />
              ))}
            </Select>
            {!typeChanged && !teamChanged ? <p className="text-xs text-(--cds-text-secondary)">지금 분류와 같습니다. 유형이나 팀을 하나 이상 바꿔 주세요.</p> : null}
          </>
        )}
        <TextArea id="triage-reason" labelText="사유" helperText="결정 기록과 변경 이력에 남습니다." rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
      </Stack>
    </Modal>
  );
}
