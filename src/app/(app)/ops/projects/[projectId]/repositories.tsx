"use client";

import { Button, Checkbox, InlineNotification, OverflowMenu, OverflowMenuItem, Select, SelectItem, SkeletonText, Stack, Tag, TextArea, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText } from "@/lib/api";
import type { ReleaseBranches } from "@/lib/release-plans";
import { recordName, RolledBack, type DeploymentRecord } from "./deployments";
import { EMPTY_RELEASE_BRANCHES, ReleaseBranchFields } from "./release-branch-fields";

// ── 응답 모양(서버 project-repositories, API 명세 23.1) ─────────

export type RepoLink = {
  repository: { id: string; fullName: string; isPrivate: boolean };
  label: string;
  routingNotes: string | null;
  isDefault: boolean;
  owners: { id: string; name: string }[];
  usable: boolean;
  issueImport: { mode: string; value: string | null };
  releaseBranches: ReleaseBranches | null;
  canPlanRelease: boolean;
  counts: { pendingTransfers: number; linkedTransfers: number; openTaskIssues: number; checkFailures: number };
  lastProduction: DeploymentRecord | null;
  version: number;
  removedAt: string | null;
  can: string[];
};
type Member = { id: string; name: string; role: "owner" | "member" };
type Run = (action: () => Promise<unknown>, done: string | ((result: unknown) => string)) => Promise<boolean>;
type RepositoryOption = { id: string; fullName: string; isPrivate: boolean };

export const MAX_LINKS = 20;
export const MAX_OWNERS = 10;

/** 저장소 카드에 쓰는 마지막 운영 배포 한 줄. */
export function LastProduction({ record }: { record: DeploymentRecord | null }) {
  if (!record) return <span className="text-(--cds-text-helper)">운영 배포 기록 없음</span>;
  const failed = record.result !== "success";
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span>
        {record.kind === "rollback" ? "롤백" : "운영 배포"} {recordName(record)} · {dateTime(record.occurredAt)}
      </span>
      {failed ? (
        <Tag size="sm" type="red">
          실패
        </Tag>
      ) : null}
      {record.rolledBackAt ? <RolledBack at={record.rolledBackAt} /> : null}
    </span>
  );
}

/** SCR-22 저장소 영역: 저장소 카드 목록과 추가·바꾸기·빼기(API 명세 23.1). */
export function RepositorySection({ projectId, links, members, canManage, run }: { projectId: string; links: RepoLink[]; members: Member[]; canManage: boolean; run: Run }) {
  const [dialog, setDialog] = useState<null | { kind: "add" } | { kind: "edit" | "remove"; link: RepoLink }>(null);
  const setDefault = (link: RepoLink) =>
    run(
      () => api("PATCH", `/projects/${projectId}/repositories/${link.repository.id}`, { body: { expectedVersion: link.version, isDefault: true } }),
      `${link.label}을(를) 기본 저장소로 정했습니다. 새 이관·작업 이슈는 이 저장소가 먼저 골라집니다.`,
    );
  return (
    <section className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">GitHub 저장소</h2>
          <p className="text-xs text-(--cds-text-secondary)">FE·BE·앱처럼 소스가 나뉘어 있으면 저장소를 여러 개 연결합니다. 저장소마다 담당자를 정하면 그 저장소의 운영 배포·롤백과 이관 실패를 알려 줍니다.</p>
        </div>
        {canManage ? (
          <Button size="md" kind="tertiary" disabled={links.length >= MAX_LINKS} onClick={() => setDialog({ kind: "add" })}>
            저장소 추가
          </Button>
        ) : null}
      </div>
      {links.length === 0 ? (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">
          연결한 저장소가 없습니다. {canManage ? "저장소를 추가하면 티켓을 GitHub 이슈로 이관하고 배포 기록을 받을 수 있습니다." : "프로젝트 담당자가 저장소를 연결할 수 있습니다."}
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {links.map((link) => (
            <li key={link.repository.id} className="relative border border-(--cds-border-subtle-00) bg-app-surface p-4">
              <div className="flex items-start justify-between gap-2">
                <Link className="min-w-0 flex-1 no-underline" href={`/ops/projects/${projectId}/repositories/${link.repository.id}`}>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold text-(--cds-text-primary)">{link.label}</span>
                    {link.isDefault ? (
                      <Tag size="sm" type="blue">
                        기본
                      </Tag>
                    ) : null}
                    {link.usable ? null : (
                      <Tag size="sm" type="red">
                        사용 불가
                      </Tag>
                    )}
                  </span>
                  <span className="mt-0.5 block break-all font-mono text-xs text-(--cds-text-secondary)">{link.repository.fullName}</span>
                </Link>
                {link.can.includes("edit") ? (
                  <OverflowMenu size="sm" flipped aria-label={`${link.label} 메뉴`}>
                    <OverflowMenuItem itemText="이름표·담당자·담당 기능 편집" onClick={() => setDialog({ kind: "edit", link })} />
                    {link.isDefault ? null : <OverflowMenuItem itemText="기본 저장소로" onClick={() => void setDefault(link)} />}
                    <OverflowMenuItem itemText="빼기" isDelete hasDivider onClick={() => setDialog({ kind: "remove", link })} />
                  </OverflowMenu>
                ) : null}
              </div>
              {link.routingNotes ? (
                <div className="mt-3 text-xs">
                  <p className="font-semibold">담당 기능·경로</p>
                  <p className="whitespace-pre-wrap break-words">{link.routingNotes}</p>
                </div>
              ) : null}
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <dt className="text-(--cds-text-secondary)">담당자</dt>
                <dd className="text-right">{link.owners.map((o) => o.name).join(", ") || "—"}</dd>
                <dt className="text-(--cds-text-secondary)">진행 중 이관</dt>
                <dd className="text-right">{link.counts.pendingTransfers}건</dd>
                <dt className="text-(--cds-text-secondary)">열린 작업 이슈</dt>
                <dd className="text-right">{link.counts.openTaskIssues}건</dd>
                <dt className="text-(--cds-text-secondary)">CI 실패</dt>
                <dd className={`text-right ${link.counts.checkFailures ? "text-app-danger-emphasis" : ""}`}>{link.counts.checkFailures}건</dd>
              </dl>
              <p className="mt-2 border-t border-(--cds-border-subtle-00) pt-2 text-xs">
                <LastProduction record={link.lastProduction} />
              </p>
              {link.usable ? null : <p className="mt-1 text-xs text-app-danger-emphasis">지금 쓸 수 없습니다(사용 허용 해제, 접근 끊김, 설치 중지). 관리자가 GitHub 설정을 확인해야 합니다.</p>}
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === "add" ? <ConnectModal projectId={projectId} links={links} members={members} onClose={() => setDialog(null)} run={run} /> : null}
      {dialog?.kind === "edit" ? <EditModal projectId={projectId} link={dialog.link} members={members} onClose={() => setDialog(null)} run={run} /> : null}
      {dialog?.kind === "remove" ? <RemoveModal projectId={projectId} link={dialog.link} othersExist={links.length > 1} onClose={() => setDialog(null)} run={run} /> : null}
    </section>
  );
}

/** 저장소 담당자 고르기: 프로젝트 구성원만(코드·상태 정의서 19.2). */
function OwnerPicker({ members, value, onChange }: { members: Member[]; value: string[]; onChange(next: string[]): void }) {
  return (
    <fieldset>
      <legend className="cds--label">저장소 담당자 (여러 명, 최대 {MAX_OWNERS}명)</legend>
      {members.length === 0 ? <p className="text-xs text-(--cds-text-helper)">프로젝트 구성원이 없습니다.</p> : null}
      <div className="grid grid-cols-2 gap-x-4">
        {members.map((member) => (
          <Checkbox
            key={member.id}
            id={`repo-owner-${member.id}`}
            labelText={member.name}
            checked={value.includes(member.id)}
            disabled={!value.includes(member.id) && value.length >= MAX_OWNERS}
            onChange={(_, { checked }) => onChange(checked ? [...value, member.id] : value.filter((id) => id !== member.id))}
          />
        ))}
      </div>
      <p className="mt-1 text-xs text-(--cds-text-helper)">프로젝트 구성원만 고를 수 있습니다. 구성원에서 빠지면 담당도 자동으로 풀립니다.</p>
    </fieldset>
  );
}

const labelError = (failure: unknown) => (failure instanceof ApiFailure && failure.fieldCode("label") === "DUPLICATE" ? "프로젝트 안에 같은 이름표가 있습니다." : "");

function ConnectModal({ projectId, links, members, onClose, run }: { projectId: string; links: RepoLink[]; members: Member[]; onClose(): void; run: Run }) {
  const [options, setOptions] = useState<RepositoryOption[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [label, setLabel] = useState("");
  const [routingNotes, setRoutingNotes] = useState("");
  const [owners, setOwners] = useState<string[]>([]);
  const [isDefault, setIsDefault] = useState(links.length === 0);
  const [labelInvalid, setLabelInvalid] = useState("");
  const [releaseBranches, setReleaseBranches] = useState(EMPTY_RELEASE_BRANCHES);
  const [branchFailure, setBranchFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ items: RepositoryOption[] }>("GET", "/projects/repository-options").then(
      (page) => setOptions(page.items),
      (failure) => setLoadError(failureText(failure)),
    );
  }, []);
  const taken = new Set(links.map((l) => l.repository.id));
  const available = options?.filter((o) => !taken.has(o.id)) ?? [];
  const chosen = available.find((o) => o.id === repositoryId);
  const suggested = chosen ? chosen.fullName.split("/").pop()!.slice(0, 30) : "";
  const hasBranches = Object.values(releaseBranches).some((branch) => branch.trim());
  return (
    <Modal
      open
      size="md"
      modalHeading="저장소 추가"
      primaryButtonText="연결"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !repositoryId || label.trim().length > 30 || (hasBranches && Object.values(releaseBranches).some((branch) => !branch.trim()))}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setLabelInvalid("");
        setBranchFailure(null);
        const name = label.trim() || suggested;
        const ok = await run(async () => {
          try {
            return await api("POST", `/projects/${projectId}/repositories`, { body: { repositoryId, label: name, ownerIds: owners, isDefault, routingNotes: routingNotes.trim() || null, releaseBranches: hasBranches ? releaseBranches : undefined } });
          } catch (failure) {
            setLabelInvalid(labelError(failure));
            setBranchFailure(failure);
            throw failure;
          }
        }, `${name} 저장소를 연결했습니다.`);
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <Stack gap={5}>
        <p className="text-sm">관리자가 운영 설정의 GitHub 탭에서 사용을 허용한 저장소만 고를 수 있습니다. 프로젝트마다 {MAX_LINKS}개까지 연결합니다.</p>
        {loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null}
        {options && available.length === 0 ? (
          <InlineNotification kind="info" lowContrast hideCloseButton title="더 연결할 수 있는 저장소가 없습니다." subtitle="관리자가 GitHub App을 연결하고 사용할 저장소를 허용해야 합니다." />
        ) : null}
        {options ? (
          <Select id="repo-choice" labelText="저장소" value={repositoryId} onChange={(e) => {
            setRepositoryId(e.target.value);
            setReleaseBranches(EMPTY_RELEASE_BRANCHES);
            setBranchFailure(null);
          }}>
            <SelectItem value="" text="고르세요" />
            {available.map((option) => (
              <SelectItem key={option.id} value={option.id} text={`${option.fullName}${option.isPrivate ? " · 비공개" : " · 공개"}`} />
            ))}
          </Select>
        ) : !loadError ? (
          <SkeletonText />
        ) : null}
        <TextInput
          id="repo-label"
          labelText="이름표"
          helperText="예: FE, BE, iOS, Android. 비우면 저장소 이름을 씁니다."
          placeholder={suggested}
          maxLength={30}
          invalid={!!labelInvalid}
          invalidText={labelInvalid}
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            setLabelInvalid("");
          }}
        />
        <ReleaseBranchFields prefix="repo-connect" value={releaseBranches} onChange={setReleaseBranches} failure={branchFailure} optional disabled={busy || !repositoryId} />
        <RoutingNotesField id="repo-connect-routing" value={routingNotes} onChange={setRoutingNotes} />
        <OwnerPicker members={members} value={owners} onChange={setOwners} />
        <Toggle
          id="repo-default"
          labelText="기본 저장소"
          labelA="아니오"
          labelB="예"
          toggled={isDefault}
          disabled={links.length === 0}
          onToggle={setIsDefault}
        />
        <p className="-mt-3 text-xs text-(--cds-text-helper)">{links.length === 0 ? "첫 저장소는 기본 저장소가 됩니다." : "새 이관·작업 이슈를 만들 때 먼저 골라지는 저장소입니다."}</p>
      </Stack>
    </Modal>
  );
}

function EditModal({ projectId, link, members, onClose, run }: { projectId: string; link: RepoLink; members: Member[]; onClose(): void; run: Run }) {
  const [label, setLabel] = useState(link.label);
  const [routingNotes, setRoutingNotes] = useState(link.routingNotes ?? "");
  const [owners, setOwners] = useState(link.owners.map((o) => o.id));
  const [labelInvalid, setLabelInvalid] = useState("");
  const [busy, setBusy] = useState(false);
  // 구성원에서 빠졌지만 아직 담당으로 남은 사람이 있을 수 없도록 서버가 지운다. 화면은 구성원 목록만 보여 준다.
  const changed = label.trim() !== link.label || (routingNotes.trim() || null) !== link.routingNotes
    || owners.length !== link.owners.length || owners.some((id) => !link.owners.some((o) => o.id === id));
  return (
    <Modal
      open
      size="md"
      modalHeading={`${link.label} 저장소 편집`}
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !changed || !label.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setLabelInvalid("");
        const ok = await run(async () => {
          try {
            return await api("PATCH", `/projects/${projectId}/repositories/${link.repository.id}`, { body: { expectedVersion: link.version, label: label.trim(), ownerIds: owners, routingNotes: routingNotes.trim() || null } });
          } catch (failure) {
            setLabelInvalid(labelError(failure));
            throw failure;
          }
        }, "저장소 설정을 저장했습니다.");
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <Stack gap={5}>
        <p className="break-all font-mono text-sm">{link.repository.fullName}</p>
        <TextInput
          id="repo-edit-label"
          labelText="이름표"
          maxLength={30}
          invalid={!!labelInvalid}
          invalidText={labelInvalid}
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            setLabelInvalid("");
          }}
        />
        <RoutingNotesField id="repo-edit-routing" value={routingNotes} onChange={setRoutingNotes} />
        <OwnerPicker members={members} value={owners} onChange={setOwners} />
      </Stack>
    </Modal>
  );
}

function RoutingNotesField({ id, value, onChange }: { id: string; value: string; onChange(value: string): void }) {
  return <TextArea id={id} labelText="담당 기능·경로 (선택)" helperText="티켓을 분석할 때 참고합니다. 예를 들어 주문 조회·내보내기 기능이나 /api/orders 경로를 적어 주세요." maxLength={1000} rows={3} value={value} onChange={(event) => onChange(event.target.value)} />;
}

function RemoveModal({ projectId, link, othersExist, onClose, run }: { projectId: string; link: RepoLink; othersExist: boolean; onClose(): void; run: Run }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const mustMoveDefault = link.isDefault && othersExist;
  return (
    <Modal
      open
      danger
      size="sm"
      modalHeading={`${link.label} 빼기`}
      primaryButtonText="빼기"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || mustMoveDefault}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setBlocked(null);
        const ok = await run(async () => {
          try {
            return await api("POST", `/projects/${projectId}/repositories/${link.repository.id}/remove`, { body: { reason: reason.trim() || null } });
          } catch (failure) {
            if (failure instanceof ApiFailure && failure.code === "REPOSITORY_BUSY") {
              const counts = failure.blocking;
              setBlocked(`진행 중인 이관 ${counts?.transfers ?? 0}건, 작업 이슈 ${counts?.taskIssues ?? 0}건이 끝나야 뺄 수 있습니다.`);
            }
            throw failure;
          }
        }, `${link.label} 저장소를 뺐습니다. 이미 연결된 이슈와 배포 기록은 그대로 남습니다.`);
        setBusy(false);
        if (ok) onClose();
      }}
    >
      <Stack gap={4}>
        <p className="text-sm">
          <span className="font-mono">{link.repository.fullName}</span>을(를) 새 이관·작업 이슈의 대상에서 뺍니다. 이미 연결된 이관·작업 이슈, 웹훅 반영, 배포 기록은 그대로 이어집니다. 가져오기를 끄고 담당자 지정을 풉니다.
        </p>
        {mustMoveDefault ? <InlineNotification kind="warning" lowContrast hideCloseButton title="기본 저장소는 뺄 수 없습니다." subtitle="다른 저장소를 먼저 기본으로 정하세요." /> : null}
        {blocked ? <InlineNotification kind="error" lowContrast hideCloseButton title="뺄 수 없습니다." subtitle={blocked} /> : null}
        <TextArea id="repo-remove-reason" labelText="사유 (선택)" maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Stack>
    </Modal>
  );
}
