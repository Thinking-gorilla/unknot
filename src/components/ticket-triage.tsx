"use client";

import { Button, InlineNotification, Modal, Select, SelectItem, Stack, Tag, TextArea } from "@carbon/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { failureLine, Panel, type BaseDetail } from "@/components/ticket-detail";
import { api, ApiFailure, dateTime, newKey, TYPE_NAMES } from "@/lib/api";

// ── 응답 모양(서버 getTriage, API 명세 16.1) ─────────────────────

type Team = { id: string; name: string } | null;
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
};
type TriageDecision = { id: string; action: "accept" | "modify"; runId: string | null; before: { type: string; team: Team }; after: { type: string; team: Team }; reason: string; decidedBy: { name: string }; createdAt: string };
type TriageView = { enabled: boolean; current: { type: string; team: Team }; runs: TriageRun[]; decisions: TriageDecision[] };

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
export function TriagePanel({ ticket, teams, run }: { ticket: BaseDetail; teams: { id: string; name: string }[]; run: Run }) {
  const [view, setView] = useState<TriageView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [requestError, setRequestError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [deciding, setDeciding] = useState<"accept" | "modify" | null>(null);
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
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [moving, load]);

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

  if (!view) return <Panel title="AI 분류 추천">{loadError ? <p className="text-sm text-app-danger">{loadError}</p> : <p className="text-sm text-(--cds-text-secondary)">불러오는 중…</p>}</Panel>;
  const editable = ticket.can.includes("edit");
  const recommendation = latest?.status === "succeeded" ? latest.recommendation : null;

  return (
    <Panel
      title="AI 분류 추천"
      actions={
        view.enabled && editable ? (
          <Button size="sm" kind="ghost" disabled={requesting || moving} onClick={() => void requestRun()}>
            다시 추천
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
              <div className="mt-2 border-l-4 border-app-pending-border bg-app-surface p-3">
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
    </Panel>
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
