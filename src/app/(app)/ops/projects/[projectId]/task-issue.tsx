"use client";

import { Button, InlineNotification, Select, SelectItem, SkeletonText, Stack, Tag, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useEffect, useRef, useState } from "react";
import { ReasonModal } from "@/components/ticket-detail";
import {
  api, ApiFailure, dateTime, failureText, ISSUE_STATE_NAMES, TASK_ISSUE_ORIGIN_NAMES, TASK_ISSUE_STATUS_NAMES, TASK_ISSUE_STATUS_TAGS, TRANSFER_ERROR_NAMES,
} from "@/lib/api";

/** 작업 응답의 요약(API 명세 19.5). */
export type TaskGithub = { status: string; origin?: string; issueNumber: number | null; url: string | null; issueState: string | null; syncPausedReason: string | null } | null;
/** 연결 응답(API 명세 19.5). */
type IssueLink = {
  id: string;
  status: string;
  origin: string;
  repository: { fullName: string };
  issueNumber: number | null;
  url: string | null;
  issueState: string | null;
  assignee: { login: string; user: { id: string; name: string } | null } | null;
  syncPausedReason: string | null;
  error: { kind: string; message: string | null } | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
};
type Preview = { repository: { id: string; label: string; fullName: string }; title: string; body: string };
/** 이슈를 만들 수 있는 저장소(사용 가능한 연결). */
export type IssueTarget = { id: string; label: string; fullName: string; isDefault: boolean };
type Note = { kind: "success" | "error" | "warning" | "info"; text: string };

/** 이슈가 생기는 중이라 자주 다시 읽어야 하는지. */
const moving = (status?: string) => status === "queued" || status === "in_progress";

/** 연결된 작업은 제목과 완료가 GitHub을 따른다(코드·상태 정의서 15.6). */
export const issueLocked = (github: TaskGithub) => github?.status === "linked";

export function IssueBadge({ github }: { github: TaskGithub }) {
  if (!github) return null;
  const imported =
    github.origin === "imported" ? (
      <Tag size="sm" type="cyan" title="GitHub 이슈에서 가져온 작업">
        가져옴
      </Tag>
    ) : null;
  if (github.status === "linked" && github.issueNumber)
    return (
      <span className="flex shrink-0 flex-wrap justify-end gap-1">
        {imported}
        <Tag size="sm" type={github.issueState === "closed" ? "gray" : "green"} title={`GitHub 이슈 ${ISSUE_STATE_NAMES[github.issueState ?? ""] ?? ""}`}>
          #{github.issueNumber}
        </Tag>
      </span>
    );
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1">
      {imported}
      <Tag size="sm" type={TASK_ISSUE_STATUS_TAGS[github.status] ?? "gray"}>
        {`이슈 ${TASK_ISSUE_STATUS_NAMES[github.status] ?? github.status}`}
      </Tag>
    </span>
  );
}

/**
 * 작업 창의 "GitHub 이슈" 칸. 이슈 만들기(미리보기 → 확정), 확인 필요일 때의 복구(대조·다시 시도, 관리자의 미생성 확정·수동 연결),
 * 가져온 작업 표시와 동기화 중지 사유를 보여 준다.
 */
export function TaskIssue({
  taskId,
  summary,
  repositories,
  canWrite,
  isAdmin,
  onChanged,
}: {
  taskId: string;
  summary: TaskGithub;
  repositories: IssueTarget[];
  canWrite: boolean;
  isAdmin: boolean;
  onChanged(): void;
}) {
  const [link, setLink] = useState<IssueLink | null | undefined>(summary ? undefined : null);
  const [tick, setTick] = useState(0);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | "create" | "not_created" | "manual">(null);

  // 부모 함수는 매번 새로 오므로 최신 것만 기억한다.
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  const last = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!summary && tick === 0) return;
    let live = true;
    api<IssueLink>("GET", `/tasks/${taskId}/github-issue`).then(
      (next) => {
        if (!live) return;
        // 만드는 중이던 이슈가 연결되면 작업(제목·상태)이 바뀌었을 수 있어 부모도 다시 읽는다.
        if (moving(last.current) && !moving(next.status)) changed.current();
        last.current = next.status;
        setLink(next);
      },
      (failure) => live && setLink(failure instanceof ApiFailure && failure.status === 404 ? null : (current) => current ?? null),
    );
    return () => {
      live = false;
    };
  }, [taskId, summary, tick]);

  // 생성 대기·생성 중이면 몇 초마다 다시 읽는다.
  useEffect(() => {
    if (!moving(link?.status)) return;
    const timer = setTimeout(() => setTick((n) => n + 1), 3000);
    return () => clearTimeout(timer);
  }, [link]);

  /** 동작 하나를 하고 연결을 다시 읽는다. */
  const act = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setNote(null);
    try {
      await action();
      setNote({ kind: "success", text: done });
      setTick((n) => n + 1);
      onChanged();
      return true;
    } catch (failure) {
      setNote({ kind: "error", text: issueFailure(failure) });
      setTick((n) => n + 1);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const canCreate = canWrite && repositories.length > 0 && (link === null || link?.status === "disconnected");
  const status = link?.status;

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p className="cds--label mb-0">GitHub 이슈</p>
        {canCreate ? (
          <Button size="sm" kind="tertiary" disabled={busy} onClick={() => setDialog("create")}>
            {link?.status === "disconnected" ? "새 이슈 만들기" : "GitHub 이슈 만들기"}
          </Button>
        ) : null}
      </div>
      {note ? <InlineNotification className="mb-2" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
      {link === undefined ? (
        <SkeletonText />
      ) : link === null ? (
        <p className="text-sm text-(--cds-text-secondary)">
          {repositories.length ? "연결된 이슈가 없습니다." : "쓸 수 있는 프로젝트 저장소가 없습니다. 저장소를 연결하면 이 작업을 이슈로 만들 수 있습니다."}
        </p>
      ) : (
        <div className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Tag size="sm" type={TASK_ISSUE_STATUS_TAGS[link.status] ?? "gray"}>
              {TASK_ISSUE_STATUS_NAMES[link.status] ?? link.status}
            </Tag>
            {link.issueNumber ? (
              link.url ? (
                <a className="cds--link font-mono" href={link.url} target="_blank" rel="noreferrer">
                  {link.repository.fullName}#{link.issueNumber}
                </a>
              ) : (
                <span className="font-mono">
                  {link.repository.fullName}#{link.issueNumber}
                </span>
              )
            ) : (
              <span className="font-mono text-(--cds-text-secondary)">{link.repository.fullName}</span>
            )}
            {link.issueState ? <span className="text-xs text-(--cds-text-secondary)">이슈 {ISSUE_STATE_NAMES[link.issueState] ?? link.issueState}</span> : null}
            <Tag size="sm" type={link.origin === "imported" ? "cyan" : "outline"}>
              {TASK_ISSUE_ORIGIN_NAMES[link.origin] ?? link.origin}
            </Tag>
          </div>
          {link.assignee ? (
            <p className="mt-1 text-xs text-(--cds-text-secondary)">
              GitHub 담당자 <span className="font-mono">{link.assignee.login}</span>
              {link.assignee.user ? ` → ${link.assignee.user.name}` : " (대응하는 사용자가 없어 작업 담당자를 비웠습니다. 관리자가 운영 설정 > GitHub에서 계정을 대응할 수 있습니다.)"}
            </p>
          ) : null}
          {link.syncPausedReason ? (
            <InlineNotification
              className="mt-2"
              kind="warning"
              lowContrast
              hideCloseButton
              title="GitHub 동기화를 멈췄습니다."
              subtitle={`${link.syncPausedReason} 저장소를 다시 쓸 수 있게 되면 이슈를 다시 읽어 맞춥니다.`}
            />
          ) : null}
          {moving(link.status) ? <p className="mt-1 text-xs text-(--cds-text-secondary)">GitHub에 이슈를 만드는 중입니다. 잠시 뒤 자동으로 다시 읽습니다.</p> : null}
          {link.status === "needs_review" ? (
            <p className="mt-1 text-xs text-app-danger-emphasis">
              이슈가 만들어졌는지 확실하지 않습니다. 먼저 대조로 GitHub에서 이 작업의 식별표가 있는 이슈를 찾아 보세요. 없으면 다시 시도하고, 여러 건이면 관리자가 이슈 번호로 연결하거나 만들지 않음으로 확정합니다.
            </p>
          ) : null}
          {link.status === "disconnected" ? <p className="mt-1 text-xs text-(--cds-text-secondary)">GitHub에서 이슈가 지워지거나 옮겨져 연결이 끊겼습니다. 작업은 그대로 남습니다.</p> : null}
          {link.error ? (
            <p className="mt-1 text-xs text-app-danger-emphasis">
              {TRANSFER_ERROR_NAMES[link.error.kind] ?? link.error.kind}
              {link.error.message ? ` · ${link.error.message}` : ""}
            </p>
          ) : null}
          <p className="mt-1 text-xs text-(--cds-text-helper)">
            시도 {link.attempts}회 · 마지막 변경 {dateTime(link.updatedAt)}
          </p>
          {canWrite && (status === "needs_review" || status === "not_created") ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {status === "needs_review" ? (
                <Button size="sm" kind="tertiary" disabled={busy} onClick={() => void act(() => api("POST", `/tasks/${taskId}/github-issue/reconcile`), "GitHub과 대조했습니다.")}>
                  대조
                </Button>
              ) : null}
              <Button size="sm" kind="ghost" disabled={busy} onClick={() => void act(() => api("POST", `/tasks/${taskId}/github-issue/retry`), "다시 시도를 요청했습니다.")}>
                다시 시도
              </Button>
              {status === "needs_review" && isAdmin ? (
                <>
                  <Button size="sm" kind="ghost" disabled={busy} onClick={() => setDialog("manual")}>
                    이슈 번호로 연결
                  </Button>
                  <Button size="sm" kind="danger--ghost" disabled={busy} onClick={() => setDialog("not_created")}>
                    만들지 않음으로 확정
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {dialog === "create" ? (
        <CreateIssueModal
          repositories={repositories}
          taskId={taskId}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setNote({ kind: "success", text });
            setLink(undefined);
            setTick((n) => n + 1);
            onChanged();
          }}
        />
      ) : null}
      {dialog === "not_created" ? (
        <ReasonModal
          open
          danger
          heading="만들지 않음으로 확정"
          label="사유"
          helper="GitHub에 이 작업의 이슈가 없다고 확인한 근거를 적습니다. 변경 이력에 남고, 나중에 다시 시도할 수 있습니다."
          submitText="확정"
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            const ok = await act(() => api("POST", `/tasks/${taskId}/github-issue/not-created`, { body: { reason } }), "만들지 않음으로 확정했습니다.");
            if (ok) setDialog(null);
            return ok;
          }}
        />
      ) : null}
      {dialog === "manual" && link ? (
        <ManualLinkModal
          repository={link.repository.fullName}
          onClose={() => setDialog(null)}
          onSubmit={async (body) => {
            const ok = await act(() => api("POST", `/tasks/${taskId}/github-issue/manual-link`, { body }), `이슈 #${body.issueNumber}에 연결했습니다.`);
            if (ok) setDialog(null);
            return ok;
          }}
        />
      ) : null}
    </div>
  );
}

function issueFailure(failure: unknown) {
  if (failure instanceof ApiFailure) {
    if (failure.fieldCode("repository") === "NOT_ALLOWED") return "기본 저장소가 없거나 지금 쓸 수 없습니다. 저장소를 골라 주세요.";
    if (failure.fieldCode("repositoryId") === "NOT_ALLOWED") return "고른 저장소가 프로젝트에 연결돼 있지 않거나 지금 쓸 수 없습니다.";
    if (failure.fieldCode("issueNumber") === "DUPLICATE") return "그 이슈는 이미 다른 작업에 연결돼 있습니다.";
    if (failure.fieldCode("issueNumber") === "NOT_ALLOWED") return "저장소에서 그 번호의 이슈를 찾지 못했습니다.";
    if (failure.code === "INVALID_TRANSITION") return "지금 상태에서는 할 수 없습니다. 최신 상태를 다시 읽었습니다.";
  }
  return failureText(failure);
}

function CreateIssueModal({ taskId, repositories, onClose, onDone }: { taskId: string; repositories: IssueTarget[]; onClose(): void; onDone(text: string): void }) {
  const [target, setTarget] = useState((repositories.find((r) => r.isDefault) ?? repositories[0])?.id ?? "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!target) return;
    api<Preview>("GET", `/tasks/${taskId}/github-issue/preview?repositoryId=${encodeURIComponent(target)}`).then(
      (next) => {
        setPreview(next);
        setLoadError("");
        // 저장소를 바꿔도 이미 고친 제목·본문은 그대로 둔다.
        setTitle((current) => current || next.title);
        setBody((current) => current || next.body);
      },
      (failure) => setLoadError(issueFailure(failure)),
    );
  }, [taskId, target]);
  return (
    <Modal
      open
      size="md"
      modalHeading="GitHub 이슈 만들기"
      primaryButtonText="이슈 만들기"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !preview || !title.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          const existing = await api<IssueLink | undefined>("POST", `/tasks/${taskId}/github-issue`, { body: { title: title.trim(), body, repositoryId: target } });
          onDone(existing ? "이미 진행 중인 연결이 있어 그 연결을 보여 줍니다." : "이슈 생성을 요청했습니다. 잠시 뒤 연결됩니다.");
          onClose();
        } catch (failure) {
          setError(issueFailure(failure));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        {repositories.length > 1 ? (
          <Select id="issue-repo" labelText="저장소" value={target} onChange={(e) => setTarget(e.target.value)}>
            {repositories.map((repo) => (
              <SelectItem key={repo.id} value={repo.id} text={`${repo.label} · ${repo.fullName}${repo.isDefault ? " (기본)" : ""}`} />
            ))}
          </Select>
        ) : null}
        {loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null}
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        {preview ? (
          <>
            <p className="text-sm">
              <span className="font-mono">{preview.repository.fullName}</span>에 이슈를 만듭니다. 제목은 GitHub 이슈를 따릅니다. 이슈를 닫고 개발 검증 조건을 채우면 작업을 완료할 수 있습니다.
            </p>
            <TextInput id="issue-title" labelText="제목" maxLength={256} value={title} onChange={(e) => setTitle(e.target.value)} />
            <TextArea id="issue-body" labelText="본문" helperText="unknot이 중복을 막는 식별표를 본문 끝에 덧붙입니다." rows={8} maxCount={19000} enableCounter value={body} onChange={(e) => setBody(e.target.value)} />
          </>
        ) : !loadError ? (
          <SkeletonText paragraph lineCount={4} />
        ) : null}
      </Stack>
    </Modal>
  );
}

function ManualLinkModal({ repository, onClose, onSubmit }: { repository: string; onClose(): void; onSubmit(body: { issueNumber: number; reason: string }): Promise<boolean> }) {
  const [number, setNumber] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const issueNumber = Number(number);
  const ok = Number.isInteger(issueNumber) && issueNumber >= 1;
  return (
    <Modal
      open
      size="sm"
      modalHeading="이슈 번호로 연결"
      primaryButtonText="연결"
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !ok || !reason.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        await onSubmit({ issueNumber, reason: reason.trim() });
        setBusy(false);
      }}
    >
      <Stack gap={5}>
        <p className="text-sm">
          <span className="font-mono">{repository}</span>에서 이 작업의 이슈를 직접 확인했을 때 번호로 연결합니다. 다른 작업에 연결된 이슈는 고를 수 없습니다.
        </p>
        <TextInput id="manual-issue" labelText="이슈 번호" inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))} />
        <TextArea id="manual-reason" labelText="사유" helperText="변경 이력에 남습니다." rows={3} maxCount={500} enableCounter value={reason} onChange={(e) => setReason(e.target.value)} />
      </Stack>
    </Modal>
  );
}
