"use client";

import { Button, InlineNotification, RadioButton, RadioButtonGroup, Select, SelectItem, SkeletonText, Tag, TextArea, TextInput } from "@carbon/react";
import { type DevTicket, type Run, missingOf, missingText, ExternalLink, FormModal } from "@/components/ticket-development-shared";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Facts } from "@/components/ticket-detail";
import { failureLine } from "@/lib/failure";
import { api, ApiFailure, dateTime, DEPLOY_RESULT_NAMES, QA_RESULT_NAMES } from "@/lib/api";

// ── QA·운영 배포 확인 ────────────────────────────────────────────

type QaView = {
  id: string;
  result: string;
  changeSetVersion: number;
  changeSet: {
    pullRequests: { number: number; mergeCommitSha: string | null; repository?: { id: string; fullName: string } }[];
    refs: { kind: string; reference: string; repository?: { id: string; fullName: string } }[];
  } | null;
  note: string;
  evidenceUrl: string | null;
  recordedBy: { name: string };
  recordedAt: string;
  current: boolean;
};
type RepoRef = { id: string; label: string; fullName: string };
type VerificationView = {
  repository?: RepoRef;
  id: string;
  qaResultId: string;
  source: string;
  deployment: { id: string } | null;
  rolledBack: boolean;
  versionRef: string;
  verifiedAt: string;
  result: string;
  evidence: string;
  reason: string;
  recordedBy: { name: string };
  createdAt: string;
};
type ChangeSet = {
  resolutionPath: string;
  version: number;
  pullRequests: {
    repository: RepoRef;
    number: number;
    title: string;
    url: string;
    mergedAt: string | null;
    mergeCommitSha: string | null;
    excluded: { at: string; by: { name: string }; reason: string | null } | null;
  }[];
  refs: { repository: RepoRef; id: string; kind: string; reference: string; reason: string; addedBy: { name: string }; createdAt: string }[];
  items: number;
  qa: QaView | null;
  verification: VerificationView | null;
  /** 변경 저장소마다 최신 QA를 가리키는 마지막 확인(API 명세 23.3). */
  repositories: (RepoRef & { verification: VerificationView | null; deployed: boolean })[];
  ready: { qa: boolean; deploy: boolean };
  can: string[];
};
type Dialog = { kind: "reference" } | { kind: "qa" } | { kind: "deploy"; repository: RepoRef } | { kind: "exclude"; prNumber: number; repository: RepoRef };

const REF_KIND_NAMES: Record<string, string> = { commit: "커밋", release: "릴리스" };
const isHttp = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());
/** datetime-local 칸의 값(브라우저 시간대, 초까지). */
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={ok ? "font-semibold text-app-success" : "text-(--cds-text-secondary)"}>{ok ? "✓" : "○"} {children}</span>;
}

/**
 * SCR-12의 "QA·운영 배포 확인" 항목(API 명세 15장). 코드 변경 티켓만 보인다.
 * 해결하려면 지금 변경 집합 버전의 QA 통과와, 그 QA를 가리키는 운영 반영 확인(성공)이 있어야 한다.
 */
export function VerificationSection({ ticket, run }: { ticket: DevTicket; run: Run }) {
  const [set, setSet] = useState<ChangeSet | null>(null);
  const [loadError, setLoadError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const changeSetVersion = ticket.development.changeSet?.version;
  const load = useCallback(
    () =>
      api<ChangeSet>("GET", `/tickets/${ticket.id}/change-set`).then(
        (next) => {
          setSet(next);
          setLoadError("");
        },
        (failure) => setLoadError(failureLine(failure)),
      ),
    [ticket.id],
  );
  // 티켓이 바뀌면(웹훅의 병합, 다른 사람의 기록) 다시 읽는다.
  useEffect(() => {
    void load();
  }, [load, ticket.version, changeSetVersion]);

  /** 기록하고 티켓과 변경 집합을 다시 읽는다. 버전 충돌이면 run 이 최신 티켓을 읽고 알린다. */
  const act = async (action: () => Promise<unknown>, done: string) => {
    const ok = await run(async () => void (await action()), done);
    await load();
    return ok;
  };

  if (loadError && !set) return <InlineNotification className="mt-10" kind="error" lowContrast hideCloseButton title="QA·운영 배포 확인을 읽지 못했습니다." subtitle={loadError} />;
  if (!set)
    return (
      <section className="mt-10">
        <h2 className="mb-3 text-lg font-semibold">QA·운영 배포 확인</h2>
        <SkeletonText paragraph lineCount={4} />
      </section>
    );
  if (set.resolutionPath !== "code_change") return null;

  const can = set.can;
  const open = can.includes("add_reference");
  const qa = set.qa;
  const missing = missingOf(set.ready);
  // 참조를 더할 수 있는 저장소: 티켓의 연결 이관 저장소(코드·상태 정의서 19.4).
  const linkedRepos: RepoRef[] = (ticket.development.transfers ?? [])
    .filter((t) => t.status === "linked")
    .map((t) => ({ id: t.repository.id, label: t.label ?? t.repository.fullName, fullName: t.repository.fullName }));
  const multi = new Set([...set.pullRequests.map((p) => p.repository.id), ...set.refs.map((r) => r.repository.id), ...linkedRepos.map((r) => r.id)]).size > 1;
  const missingRepos = set.ready.qa ? set.repositories.filter((r) => !r.deployed).map((r) => r.label) : [];
  // 수동 입력은 QA 기록자가 아닌 사람만, 배포 기록 근거는 QA 기록자도 할 수 있다(코드·상태 정의서 15.5).
  const projectId = ticket.project?.id ?? null;
  const manualAllowed = can.includes("verify_deploy");
  const recordAllowed = can.includes("verify_deploy_record");
  const deployBlocked =
    !manualAllowed && open
      ? set.ready.qa
        ? recordAllowed
          ? "이 QA를 기록한 사람은 직접 입력으로 확인할 수 없습니다. 저장소 배포 기록을 근거로는 확인할 수 있습니다."
          : "이 QA를 기록한 사람은 운영 반영을 확인할 수 없습니다. 다른 담당자나 관리자가 확인해야 합니다."
        : "지금 변경 집합의 QA 통과가 있어야 확인할 수 있습니다."
      : null;
  const snapshot = qa?.changeSet ? [...qa.changeSet.pullRequests.map((p) => `PR #${p.number}`), ...qa.changeSet.refs.map((r) => `${REF_KIND_NAMES[r.kind] ?? r.kind} ${r.reference.slice(0, 12)}`)] : [];

  return (
    <section className="mt-10">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">QA·운영 배포 확인</h2>
        <div className="flex flex-wrap gap-4 text-sm">
          <Check ok={set.ready.qa}>QA 통과</Check>
          <Check ok={set.ready.deploy}>운영 반영</Check>
        </div>
      </div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">
        변경 집합 버전 {set.version} · 항목 {set.items}건.{" "}
        {set.ready.deploy ? "해결 조건을 채웠습니다." : `해결하려면 ${missingText(missing)}${missingRepos.length ? `(${missingRepos.join(", ")})` : ""}이 필요합니다.`} 변경 집합이 바뀌면 버전이 오르고 QA와 운영 반영 확인을 다시 해야 합니다.
      </p>
      {!open ? <p className="mb-3 text-sm text-(--cds-text-secondary)">해결·종료된 티켓은 기록을 바꿀 수 없습니다. 다시 열면 새 버전으로 다시 확인합니다.</p> : null}

      <div className="border border-(--cds-border-subtle-00) p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">변경 집합</h3>
          {can.includes("add_reference") ? (
            <Button size="sm" kind="ghost" onClick={() => setDialog({ kind: "reference" })}>
              참조 더하기
            </Button>
          ) : null}
        </div>
        {set.pullRequests.length === 0 && set.refs.length === 0 ? (
          <p className="text-sm text-(--cds-text-secondary)">비어 있습니다. 연결된 이슈를 닫는 PR이 병합되면 자동으로 들어오고, 커밋이나 릴리스를 참조로 더할 수도 있습니다.</p>
        ) : (
          <ul className="text-sm">
            {set.pullRequests.map((pull) => (
              <li key={`${pull.repository.id}-${pull.number}`} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                {multi ? (
                  <Tag size="sm" type="cool-gray" title={pull.repository.fullName}>
                    {pull.repository.label}
                  </Tag>
                ) : null}
                <span className={pull.excluded ? "text-(--cds-text-helper) line-through" : ""}>
                  <ExternalLink href={pull.url}>
                    <span className="font-mono">PR #{pull.number}</span>
                  </ExternalLink>{" "}
                  {pull.title}
                </span>
                {pull.mergeCommitSha ? <span className="font-mono text-xs text-(--cds-text-secondary)">{pull.mergeCommitSha.slice(0, 7)}</span> : null}
                {pull.mergedAt ? <span className="text-xs text-(--cds-text-secondary)">병합 {dateTime(pull.mergedAt)}</span> : null}
                {pull.excluded ? (
                  <span className="text-xs text-(--cds-text-secondary)">
                    제외 · {pull.excluded.by.name} · {dateTime(pull.excluded.at)}
                    {pull.excluded.reason ? ` · ${pull.excluded.reason}` : ""}
                  </span>
                ) : can.includes("exclude_pull_request") ? (
                  <Button size="sm" kind="ghost" onClick={() => setDialog({ kind: "exclude", prNumber: pull.number, repository: pull.repository })}>
                    제외
                  </Button>
                ) : null}
              </li>
            ))}
            {set.refs.map((ref) => (
              <li key={ref.id} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                {multi ? (
                  <Tag size="sm" type="cool-gray" title={ref.repository.fullName}>
                    {ref.repository.label}
                  </Tag>
                ) : null}
                <Tag size="sm" type="outline">
                  {REF_KIND_NAMES[ref.kind] ?? ref.kind}
                </Tag>
                <span className="break-all font-mono">{ref.reference}</span>
                <span className="text-xs text-(--cds-text-secondary)">
                  {ref.reason} · {ref.addedBy.name} · {dateTime(ref.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="border border-(--cds-border-subtle-00) p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">최신 QA</h3>
            {can.includes("record_qa") ? (
              <Button size="sm" kind="tertiary" onClick={() => setDialog({ kind: "qa" })}>
                QA 결과 기록
              </Button>
            ) : null}
          </div>
          {open && !can.includes("record_qa") && set.items === 0 ? <p className="mb-2 text-xs text-(--cds-text-secondary)">변경 집합이 비어 있어 QA를 기록할 수 없습니다.</p> : null}
          {qa ? (
            <div className="text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Tag size="sm" type={qa.result === "passed" ? "green" : "red"}>
                  {QA_RESULT_NAMES[qa.result] ?? qa.result}
                </Tag>
                <span>버전 {qa.changeSetVersion}</span>
                {qa.current ? (
                  <Tag size="sm" type="blue">
                    지금 버전
                  </Tag>
                ) : (
                  <Tag size="sm" type="warm-gray">
                    이전 버전
                  </Tag>
                )}
              </div>
              {!qa.current ? <p className="mt-1 text-xs text-app-danger-emphasis">변경 집합이 바뀌어 이 결과는 더 이상 쓰이지 않습니다. 지금 버전으로 다시 QA를 기록하세요.</p> : null}
              <p className="mt-2 whitespace-pre-wrap break-words">{qa.note}</p>
              {qa.evidenceUrl ? (
                <p className="mt-1 break-all">
                  근거{" "}
                  <a className="cds--link" href={qa.evidenceUrl} target="_blank" rel="noreferrer">
                    {qa.evidenceUrl}
                  </a>
                </p>
              ) : null}
              {snapshot.length ? <p className="mt-1 text-xs text-(--cds-text-secondary)">기록 당시 항목: {snapshot.join(", ")}</p> : null}
              <p className="mt-1 text-xs text-(--cds-text-secondary)">
                {qa.recordedBy.name} · {dateTime(qa.recordedAt)}
              </p>
            </div>
          ) : (
            <p className="text-sm text-(--cds-text-secondary)">아직 기록이 없습니다.</p>
          )}
        </div>

        <div className="border border-(--cds-border-subtle-00) p-4">
          <div className="mb-2">
            <h3 className="text-sm font-semibold">운영 반영 확인{set.repositories.length > 1 ? ` · 저장소 ${set.repositories.length}개` : ""}</h3>
            {set.repositories.length > 1 ? <p className="text-xs text-(--cds-text-secondary)">변경이 들어간 저장소마다 운영 반영을 확인해야 해결할 수 있습니다.</p> : null}
          </div>
          {deployBlocked ? <p className="mb-2 text-xs text-(--cds-text-secondary)">{deployBlocked}</p> : null}
          {set.repositories.length === 0 ? <p className="text-sm text-(--cds-text-secondary)">변경 집합이 비어 있습니다.</p> : null}
          <ul className="flex flex-col gap-3">
            {set.repositories.map((repo) => (
              <li key={repo.id} className={set.repositories.length > 1 ? "border-t border-(--cds-border-subtle-00) pt-3 first:border-t-0 first:pt-0" : ""}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    {set.repositories.length > 1 || multi ? <span className="font-semibold">{repo.label}</span> : null}
                    <Check ok={repo.deployed}>{repo.deployed ? "반영 확인" : "확인 필요"}</Check>
                  </span>
                  {manualAllowed || recordAllowed ? (
                    <Button size="sm" kind="tertiary" onClick={() => setDialog({ kind: "deploy", repository: repo })}>
                      운영 반영 확인
                    </Button>
                  ) : null}
                </div>
                {repo.verification ? (
                  <VerificationText verification={repo.verification} />
                ) : (
                  <p className="mt-1 text-sm text-(--cds-text-secondary)">{qa ? "최신 QA에 대한 확인이 없습니다." : "QA 통과 뒤에 기록합니다."}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {dialog?.kind === "reference" ? (
        <ReferenceModal
          repositories={linkedRepos}
          onClose={() => setDialog(null)}
          onSubmit={(body) => act(() => api("POST", `/tickets/${ticket.id}/change-set/items`, { body: { action: "add_reference", changeSetVersion: set.version, ...body } }), "참조를 더했습니다. QA를 다시 기록해야 합니다.")}
        />
      ) : null}
      {dialog?.kind === "exclude" ? (
        <ExcludeModal
          prNumber={dialog.prNumber}
          label={multi ? dialog.repository.label : null}
          onClose={() => setDialog(null)}
          onSubmit={(reason) =>
            act(
              () =>
                api("POST", `/tickets/${ticket.id}/change-set/items`, {
                  body: { action: "exclude_pull_request", changeSetVersion: set.version, prNumber: dialog.prNumber, repositoryId: dialog.repository.id, reason },
                }),
              `${multi ? `${dialog.repository.label} ` : ""}PR #${dialog.prNumber}을 변경 집합에서 뺐습니다. QA를 다시 기록해야 합니다.`,
            )
          }
        />
      ) : null}
      {dialog?.kind === "qa" ? (
        <QaModal
          set={set}
          onClose={() => setDialog(null)}
          onSubmit={(body) => act(() => api("POST", `/tickets/${ticket.id}/qa-results`, { body: { changeSetVersion: set.version, ...body } }), "QA 결과를 기록했습니다.")}
        />
      ) : null}
      {dialog?.kind === "deploy" && qa ? (
        <DeployModal
          qa={qa}
          repository={dialog.repository}
          projectId={recordAllowed ? projectId : null}
          manualAllowed={manualAllowed}
          onClose={() => setDialog(null)}
          onSubmit={(body) =>
            act(async () => {
              try {
                return await api("POST", `/tickets/${ticket.id}/deploy-verifications`, { body: { qaResultId: qa.id, ...body, ...("deploymentId" in body ? {} : { repositoryId: dialog.repository.id }) } });
              } catch (failure) {
                if (failure instanceof ApiFailure && failure.fieldCode("deploymentId")) {
                  throw new ApiFailure(422, failure.code, "이 배포를 근거로 쓸 수 없습니다. 운영 환경에 성공했고 롤백되지 않았으며, 이 저장소의 PR 병합 커밋이 모두 포함된 QA 기록 뒤의 배포여야 합니다.");
                }
                throw failure;
              }
            }, `${set.repositories.length > 1 ? `${dialog.repository.label} ` : ""}운영 반영 확인을 기록했습니다.`)
          }
        />
      ) : null}
    </section>
  );
}

/** 저장소 하나의 마지막 운영 반영 확인. */
function VerificationText({ verification }: { verification: VerificationView }) {
  return (
    <div className="mt-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Tag size="sm" type={verification.result === "success" ? "green" : "red"}>
          {DEPLOY_RESULT_NAMES[verification.result] ?? verification.result}
        </Tag>
        <span className="font-mono">{verification.versionRef}</span>
        {verification.source === "manual" ? <span className="text-xs text-(--cds-text-secondary)">수동 확인</span> : <span className="text-xs text-(--cds-text-secondary)">배포 기록 근거</span>}
        {verification.rolledBack ? (
          <Tag size="sm" type="red">
            반영 취소됨
          </Tag>
        ) : null}
      </div>
      {verification.rolledBack ? <p className="mt-1 text-xs text-app-danger-emphasis">근거로 삼은 배포가 롤백되어 이 확인은 운영 반영 조건을 채우지 않습니다. 다시 배포한 기록으로 확인하세요.</p> : null}
      {verification.result !== "success" ? <p className="mt-1 text-xs text-app-danger-emphasis">운영 반영이 실패로 기록됐습니다. 다시 확인해 성공을 기록해야 해결할 수 있습니다.</p> : null}
      <Facts
        items={[
          ["확인 시각", dateTime(verification.verifiedAt)],
          ["근거", verification.evidence],
          ["사유", verification.reason],
          ["기록", `${verification.recordedBy.name} · ${dateTime(verification.createdAt)}`],
        ]}
      />
    </div>
  );
}

function ReferenceModal({
  repositories,
  onClose,
  onSubmit,
}: {
  repositories: RepoRef[];
  onClose(): void;
  onSubmit(body: { kind: string; reference: string; reason: string; repositoryId?: string }): Promise<boolean>;
}) {
  const [repositoryId, setRepositoryId] = useState(repositories.length === 1 ? repositories[0].id : "");
  const [kind, setKind] = useState("commit");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const value = kind === "commit" ? reference.trim().toLowerCase() : reference.trim();
  const badCommit = kind === "commit" && !!value && !/^[0-9a-f]{7,40}$/.test(value);
  return (
    <FormModal
      heading="변경 집합에 참조 더하기"
      submitText="더하기"
      disabled={!value || badCommit || !reason.trim() || (repositories.length > 1 && !repositoryId)}
      onClose={onClose}
      onSubmit={() => onSubmit({ kind, reference: value, reason: reason.trim(), ...(repositoryId ? { repositoryId } : {}) })}
    >
      <p className="text-sm">PR 없이 반영한 커밋이나 릴리스를 변경 집합에 넣습니다. 더하면 버전이 올라 QA와 운영 반영 확인을 다시 해야 합니다.</p>
      {repositories.length > 1 ? (
        <Select id="ref-repo" labelText="저장소" helperText="이 티켓을 이관한 저장소 가운데 고릅니다. 그 저장소의 운영 반영 확인이 필요해집니다." value={repositoryId} onChange={(e) => setRepositoryId(e.target.value)}>
          <SelectItem value="" text="고르세요" />
          {repositories.map((repo) => (
            <SelectItem key={repo.id} value={repo.id} text={`${repo.label} · ${repo.fullName}`} />
          ))}
        </Select>
      ) : null}
      <Select id="ref-kind" labelText="종류" value={kind} onChange={(e) => setKind(e.target.value)}>
        <SelectItem value="commit" text="커밋" />
        <SelectItem value="release" text="릴리스" />
      </Select>
      <TextInput
        id="ref-value"
        labelText={kind === "commit" ? "커밋 SHA" : "릴리스 이름"}
        helperText={kind === "commit" ? "16진수 7 ~ 40자" : "예: v1.4.2"}
        maxLength={kind === "commit" ? 40 : 200}
        invalid={badCommit}
        invalidText="16진수 7 ~ 40자로 적어 주세요."
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      <TextArea id="ref-reason" labelText="사유" rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormModal>
  );
}

function ExcludeModal({ prNumber, label, onClose, onSubmit }: { prNumber: number; label: string | null; onClose(): void; onSubmit(reason: string): Promise<boolean> }) {
  const [reason, setReason] = useState("");
  return (
    <FormModal heading={`${label ? `${label} ` : ""}PR #${prNumber} 제외`} submitText="제외" danger disabled={!reason.trim()} onClose={onClose} onSubmit={() => onSubmit(reason.trim())}>
      <p className="text-sm">이 티켓과 상관없는 병합 PR을 변경 집합에서 뺍니다. 목록에는 줄을 그어 남고, 버전이 올라 QA와 운영 반영 확인을 다시 해야 합니다.</p>
      <TextArea id="exclude-reason" labelText="사유" helperText="변경 이력에 남습니다." rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormModal>
  );
}

function QaModal({ set, onClose, onSubmit }: { set: ChangeSet; onClose(): void; onSubmit(body: { result: string; note: string; evidenceUrl?: string }): Promise<boolean> }) {
  const [result, setResult] = useState("passed");
  const [note, setNote] = useState("");
  const [evidence, setEvidence] = useState("");
  const badUrl = !!evidence.trim() && !isHttp(evidence);
  return (
    <FormModal
      heading="QA 결과 기록"
      submitText="기록"
      disabled={!note.trim() || badUrl}
      onClose={onClose}
      onSubmit={() => onSubmit({ result, note: note.trim(), ...(evidence.trim() ? { evidenceUrl: evidence.trim() } : {}) })}
    >
      <p className="text-sm">
        변경 집합 버전 {set.version}(항목 {set.items}건)으로 기록합니다. 같은 버전에 여러 번 기록할 수 있고 마지막 기록이 최신입니다.
      </p>
      <RadioButtonGroup legendText="결과" name="qa-result" valueSelected={result} onChange={(value) => setResult(String(value))}>
        <RadioButton id="qa-passed" labelText="통과" value="passed" />
        <RadioButton id="qa-failed" labelText="실패" value="failed" />
      </RadioButtonGroup>
      <TextArea id="qa-note" labelText="확인 내용" rows={4} maxCount={2000} enableCounter value={note} onChange={(e) => setNote(e.target.value)} />
      <TextInput
        id="qa-evidence"
        labelText="근거 주소 (선택)"
        placeholder="https://"
        maxLength={500}
        invalid={badUrl}
        invalidText="http 또는 https 주소로 적어 주세요."
        value={evidence}
        onChange={(e) => setEvidence(e.target.value)}
      />
    </FormModal>
  );
}

type DeployBody = { versionRef: string; verifiedAt: string; result: string; evidence: string; reason: string } | { deploymentId: string; reason: string };
type Candidate = { id: string; kind: string; environment: string | null; isProduction: boolean; result: string; version: string | null; commitSha: string | null; occurredAt: string; rolledBackAt: string | null };

/**
 * 운영 반영 확인. 저장소 배포 기록을 고르는 방식(API 명세 19.3)과 직접 입력(M4)이 있다.
 * 직접 입력은 QA를 기록한 사람이 할 수 없고, 배포 기록은 누구나(쓰기 권한자) 고를 수 있다.
 */
function DeployModal({
  qa,
  repository,
  projectId,
  manualAllowed,
  onClose,
  onSubmit,
}: {
  qa: QaView;
  repository: RepoRef;
  projectId: string | null;
  manualAllowed: boolean;
  onClose(): void;
  onSubmit(body: DeployBody): Promise<boolean>;
}) {
  // 창을 연 시각. 확인 시각의 기본값이자 상한이다(서버는 보낸 시각 기준으로 다시 확인한다).
  const [opened] = useState(() => new Date());
  const [mode, setMode] = useState<"record" | "manual">(projectId ? "record" : "manual");
  const [form, setForm] = useState(() => ({ versionRef: "", verifiedAt: localInput(opened), result: "success", evidence: "", reason: "" }));
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [choice, setChoice] = useState("");
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const at = new Date(form.verifiedAt);
  const badTime = Number.isNaN(at.getTime()) || at.getTime() > opened.getTime() + 999 || at.getTime() < new Date(qa.recordedAt).getTime() - 999;

  useEffect(() => {
    if (!projectId) return;
    // 운영·성공·롤백되지 않았고 QA 기록 뒤의 배포만 근거가 된다(코드·상태 정의서 15.5).
    api<{ items: Candidate[] }>("GET", `/projects/${projectId}/deployments?kind=deployment&result=success&repository=${encodeURIComponent(repository.id)}&limit=100`).then(
      (page) =>
        setCandidates(
          page.items.filter((r) => r.kind === "deployment" && r.result === "success" && r.isProduction && !r.rolledBackAt && new Date(r.occurredAt).getTime() >= new Date(qa.recordedAt).getTime()),
        ),
      (failure) => setLoadError(failureLine(failure)),
    );
  }, [projectId, qa.recordedAt, repository.id]);

  const manualBlocked = mode === "manual" && !manualAllowed;
  const disabled =
    !form.reason.trim() || manualBlocked || (mode === "record" ? !choice : !form.versionRef.trim() || !form.evidence.trim() || badTime);
  return (
    <FormModal
      heading={`운영 반영 확인 · ${repository.label}`}
      submitText="기록"
      disabled={disabled}
      onClose={onClose}
      onSubmit={() =>
        onSubmit(
          mode === "record"
            ? { deploymentId: choice, reason: form.reason.trim() }
            : { versionRef: form.versionRef.trim(), verifiedAt: at.toISOString(), result: form.result, evidence: form.evidence.trim(), reason: form.reason.trim() },
        )
      }
    >
      <p className="text-sm">
        {qa.recordedBy.name}님이 {dateTime(qa.recordedAt)}에 기록한 QA 통과(버전 {qa.changeSetVersion})가 <span className="font-mono">{repository.fullName}</span>의 운영에 반영됐는지 기록합니다.
      </p>
      {projectId ? (
        <RadioButtonGroup legendText="근거" name="deploy-mode" valueSelected={mode} onChange={(value) => setMode(value === "manual" ? "manual" : "record")}>
          <RadioButton id="deploy-mode-record" labelText="저장소 배포 기록에서 고르기" value="record" />
          <RadioButton id="deploy-mode-manual" labelText="직접 입력" value="manual" />
        </RadioButtonGroup>
      ) : null}
      {mode === "record" ? (
        <>
          <p className="text-xs text-(--cds-text-secondary)">
            운영 환경에 성공했고 롤백되지 않은, QA 기록 뒤의 배포만 고를 수 있습니다. 변경 집합의 PR 병합 커밋이 모두 그 배포에 포함돼야 하며 서버가 GitHub에서 확인합니다. 반영 버전과 확인 시각은 배포 기록의 값을 씁니다.
          </p>
          {loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null}
          {!candidates ? (
            loadError ? null : <SkeletonText paragraph lineCount={3} />
          ) : candidates.length === 0 ? (
            <p className="bg-app-surface-muted px-4 py-4 text-center text-sm text-(--cds-text-secondary)">고를 수 있는 운영 배포가 없습니다. GitHub에서 운영에 배포한 뒤 다시 열거나 직접 입력하세요.</p>
          ) : (
            <RadioButtonGroup legendText="운영 배포 (최근 순)" name="deploy-record" orientation="vertical" valueSelected={choice} onChange={(value) => setChoice(String(value))}>
              {candidates.map((record) => (
                <RadioButton
                  key={record.id}
                  id={`deploy-record-${record.id}`}
                  value={record.id}
                  labelText={`${record.version ?? record.commitSha?.slice(0, 7) ?? record.id.slice(0, 8)} · ${record.environment ?? "—"} · ${dateTime(record.occurredAt)}${record.version && record.commitSha ? ` · ${record.commitSha.slice(0, 7)}` : ""}`}
                />
              ))}
            </RadioButtonGroup>
          )}
        </>
      ) : manualBlocked ? (
        <InlineNotification kind="warning" lowContrast hideCloseButton title="이 QA를 기록한 사람은 직접 입력으로 확인할 수 없습니다." subtitle="저장소 배포 기록을 고르거나 다른 담당자에게 확인을 맡기세요." />
      ) : (
        <>
          <p className="text-xs text-(--cds-text-secondary)">직접 입력은 QA를 기록한 사람이 아닌 다른 사람이 합니다.</p>
          <TextInput id="deploy-version" labelText="반영 버전" helperText="배포한 버전이나 태그, 커밋" maxLength={100} value={form.versionRef} onChange={(e) => set({ versionRef: e.target.value })} />
          <TextInput
            id="deploy-at"
            type="datetime-local"
            step={1}
            labelText="확인 시각"
            helperText="QA 기록 뒤, 지금 이전이어야 합니다."
            min={localInput(new Date(qa.recordedAt))}
            max={localInput(opened)}
            invalid={badTime}
            invalidText="QA 기록 뒤이고 지금 이전인 시각으로 적어 주세요."
            value={form.verifiedAt}
            onChange={(e) => set({ verifiedAt: e.target.value })}
          />
          <RadioButtonGroup legendText="결과" name="deploy-result" valueSelected={form.result} onChange={(value) => set({ result: String(value) })}>
            <RadioButton id="deploy-success" labelText="성공" value="success" />
            <RadioButton id="deploy-failed" labelText="실패" value="failed" />
          </RadioButtonGroup>
          <TextInput id="deploy-evidence" labelText="근거" helperText="배포 기록 주소나 운영에서 확인한 내용" maxLength={500} value={form.evidence} onChange={(e) => set({ evidence: e.target.value })} />
        </>
      )}
      <TextArea
        id="deploy-reason"
        labelText="사유"
        helperText={mode === "record" ? "이 배포를 근거로 삼은 이유. 변경 이력에 남습니다." : "수동으로 확인한 이유. 변경 이력에 남습니다."}
        rows={3}
        maxCount={500}
        enableCounter
        value={form.reason}
        onChange={(e) => set({ reason: e.target.value })}
      />
    </FormModal>
  );
}
