"use client";

import { Button, InlineNotification, Tag, TextInput } from "@carbon/react";
import { useState } from "react";
import { api, ApiFailure, failureText } from "@/lib/api";
import type { WorkInput } from "@/lib/task-work";
import type { TaskDetail } from "./project";

type Preview = { confirmation: string; untrustedContent: { preview: { note: string; minutes?: number; source: { title: string } } } };

/** 투입시간·해결 방법 하나를 원본 이슈 하나에 남긴다. 먼저 내용을 보여 주고, 확인하면 보낸다. */
export function PostEntry({ task, entry, url, editable, onChange }: { task: TaskDetail; entry: string; url: string; editable: boolean; onChange(task: TaskDetail): void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [remoteId, setRemoteId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const service = url.startsWith("https://github.com/") ? "GitHub" : "Jira";
  const issue = url.split("/").pop();
  const last = [...task.work.events].reverse().find(({ action }) => "entry" in action && action.entry === entry && action.url === url)?.action.kind;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setPreview(null);
      const code = failure instanceof ApiFailure ? failure.code : "";
      setError(code === "POST_UNCONFIRMED" ? `${service}에 등록됐는지 확인하지 못했습니다. 이슈를 직접 열어 확인해 주세요.` : failureText(failure));
      // 보내다 실패해도 전송 기록은 남는다. 최신 상태를 읽어 다음에 할 일을 보여 준다.
      await api<TaskDetail>("GET", `/tasks/${task.id}`).then(onChange, () => undefined);
    } finally {
      setBusy(false);
    }
  }
  const post = <T,>(confirmation?: string) => api<T>("POST", `/tasks/${task.id}/post`, { body: { expectedVersion: task.version, url, entry, confirmation } });
  const record = (work: WorkInput) => run(async () => onChange(await api<TaskDetail>("PATCH", `/tasks/${task.id}`, { body: { expectedVersion: task.version, work } })));

  if (last === "posted") return <Tag size="sm" type="green">{service}에 남김 · {issue}</Tag>;
  if (!editable) return null;
  return (
    <div className="space-y-2 py-1">
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      {last === "sending" ? (
        <div className="space-y-2 bg-app-surface-muted p-3">
          <p><a className="cds--link" href={url} target="_blank" rel="noreferrer">{issue}</a>에 등록됐는지 확인이 필요합니다. 등록돼 있으면 댓글이나 작업 로그의 번호를, 없으면 등록 안 됨을 기록하세요.</p>
          <TextInput id={`remote-${entry}-${issue}`} size="sm" labelText="등록된 번호" value={remoteId} onChange={(event) => setRemoteId(event.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !/^\d{1,20}$/.test(remoteId.trim())} onClick={() => void record({ kind: "posted", url, entry, remoteId: remoteId.trim() })}>등록됨</Button>
            <Button size="sm" kind="tertiary" disabled={busy} onClick={() => void record({ kind: "not_sent", url, entry })}>등록 안 됨</Button>
          </div>
        </div>
      ) : preview ? (
        <div className="space-y-2 bg-app-surface-muted p-3">
          <p><strong>{issue}</strong> {preview.untrustedContent.preview.source.title}</p>
          <p>{preview.untrustedContent.preview.minutes ? `작업 로그 ${preview.untrustedContent.preview.minutes}분` : "댓글"}</p>
          <p className="whitespace-pre-wrap">{preview.untrustedContent.preview.note}</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              await post(preview.confirmation);
              setPreview(null);
              onChange(await api<TaskDetail>("GET", `/tasks/${task.id}`));
            })}>{busy ? "보내는 중…" : service === "Jira" ? "내 이름으로 보내기" : "보내기"}</Button>
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => setPreview(null)}>취소</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" kind="tertiary" disabled={busy} onClick={() => void run(async () => setPreview(await post<Preview>()))}>{service}에 남기기 · {issue}</Button>
      )}
    </div>
  );
}
