"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, SkeletonText, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "@/components/app-modal";
import { api, ApiFailure, failureText } from "@/lib/api";
import { JIRA_IMPORT_MAX, JIRA_STATUS_FILTERS, type JiraImportResult, type JiraIssuePage, type JiraIssueView } from "@/lib/jira-import";
import type { TaskDetail } from "./project";

// ── Jira 이슈 가져오기 (API 명세 27장, 화면 설계 21장) ───────────

const CATEGORY_TAGS = { new: "gray", indeterminate: "blue", done: "green" } as const;
const StatusTag = ({ issue }: { issue: JiraIssueView }) => <Tag size="sm" type={CATEGORY_TAGS[issue.category]}>{issue.status}</Tag>;
const START = { q: "", status: "open", assignee: "" };

export function JiraImport({ projectId, isAdmin, onClose, onImported }: {
  projectId: string; isAdmin: boolean; onClose: () => void; onImported: (text: string, kind: "success" | "warning") => void;
}) {
  const [text, setText] = useState("");
  const [filter, setFilter] = useState(START);
  const [page, setPage] = useState<JiraIssuePage | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // 읽기의 순번. 조건을 빠르게 바꿔도 마지막 조건의 결과만 남긴다.
  const turn = useRef(0);
  const base = `/projects/${projectId}/jira-issues`;

  const read = useCallback((next: typeof START, before: JiraIssuePage | null = null) => {
    const mine = ++turn.current;
    const query = new URLSearchParams(Object.entries(next).filter(([, value]) => value));
    if (before?.nextCursor) query.set("cursor", before.nextCursor);
    return api<JiraIssuePage>("GET", `${base}?${query}`).then((result) => {
      if (mine !== turn.current) return;
      // 넘겨 읽는 사이에 바뀐 이슈가 두 번 올 수 있다.
      const seen = new Set(before?.items.map((item) => item.key));
      setPage({ items: [...(before?.items ?? []), ...result.items.filter((item) => !seen.has(item.key))], nextCursor: result.nextCursor });
      setError(null);
    }, (failure) => {
      if (mine === turn.current) setError(failure);
    }).finally(() => {
      if (mine === turn.current) setLoading(false);
    });
  }, [base]);
  useEffect(() => {
    void read(START);
    api<{ items: { id: string; name: string }[] }>("GET", `${base}/assignees`).then(({ items }) => setPeople(items), () => undefined);
  }, [read, base]);

  const apply = (patch: Partial<typeof START>) => {
    const next = { ...filter, q: text.trim(), ...patch };
    setFilter(next);
    setPage(null);
    setError(null);
    setLoading(true);
    void read(next);
  };
  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const { created, skipped, failed } = await api<JiraImportResult>("POST", `${base}/import`, { body: { keys: picked } });
      const parts = [`Jira 이슈 ${created.length}건을 작업으로 만들었습니다.`];
      if (skipped.length) parts.push(`이미 가져온 ${skipped.length}건은 건너뛰었습니다.`);
      if (failed.length) parts.push(`가져오지 못한 이슈: ${failed.join(", ")}`);
      onImported(parts.join(" "), failed.length ? "warning" : "success");
    } catch (failure) {
      setError(failure);
      setSaving(false);
    }
  }
  const unset = error instanceof ApiFailure && error.code === "JIRA_NOT_CONFIGURED";
  const noAccount = error instanceof ApiFailure && (error.code === "JIRA_ACCOUNT_REQUIRED" || error.code === "JIRA_ACCOUNT_REJECTED");
  const full = picked.length >= JIRA_IMPORT_MAX;

  return (
    <Modal open size="lg" modalHeading="Jira에서 가져오기" primaryButtonText={saving ? "가져오는 중…" : picked.length ? `${picked.length}건 가져오기` : "가져오기"} secondaryButtonText="취소"
      primaryButtonDisabled={saving || !picked.length} onRequestClose={onClose} onRequestSubmit={() => void save()}>
      <Stack gap={5}>
        <p className="text-sm text-(--cds-text-secondary)">고른 이슈마다 백로그에 작업을 하나씩 만듭니다. 제목과 Jira 링크, 지금 상태를 가져오며 이후의 변경은 자동으로 맞추지 않습니다.</p>
        {unset ? (
          <div>
            <InlineNotification kind="info" lowContrast hideCloseButton title="이 프로젝트에서 쓸 Jira가 설정되지 않았습니다."
              subtitle={isAdmin ? "연동 탭에서 막힌 단계를 확인하고 Jira 키를 골라 주세요." : "관리자에게 Jira 연결과 이 프로젝트의 Jira 키 설정을 요청해 주세요."} />
            <Link className="cds--link mt-3 inline-block" href="?tab=connections" scroll={false} onClick={onClose}>연동 탭 열기</Link>
          </div>
        ) : noAccount ? (
          <div>
            <InlineNotification kind="info" lowContrast hideCloseButton title={failureText(error)} subtitle="본인의 Jira 권한으로 이슈를 보고, 본인 이름으로 공수와 댓글을 남깁니다." />
            <Link className="cds--link mt-3 inline-block" href="?tab=connections" scroll={false} onClick={onClose}>연동 탭에서 연결</Link>
          </div>
        ) : (
          <>
            <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); apply({}); }}>
              <div className="min-w-56 flex-1"><TextInput id="jira-q" labelText="제목 또는 이슈 번호" placeholder="예: 견적, CL-123" maxLength={200} value={text} onChange={(event) => setText(event.target.value)} /></div>
              <div className="w-32"><Select id="jira-status" labelText="상태" value={filter.status} onChange={(event) => apply({ status: event.target.value })}>
                {Object.entries(JIRA_STATUS_FILTERS).map(([value, name]) => <SelectItem key={value} value={value} text={name} />)}
              </Select></div>
              {people.length ? (
                <div className="w-44"><Select id="jira-assignee" labelText="담당자" value={filter.assignee} onChange={(event) => apply({ assignee: event.target.value })}>
                  <SelectItem value="" text="전체" />
                  <SelectItem value="none" text="담당자 없음" />
                  {people.map((person) => <SelectItem key={person.id} value={person.id} text={person.name} />)}
                </Select></div>
              ) : null}
              <Button type="submit" size="md" kind="tertiary">검색</Button>
            </form>
            {error ? <InlineNotification kind="error" lowContrast hideCloseButton role="alert" title={failureText(error)} /> : null}
            {page?.items.length ? (
              <Table size="md" aria-label="Jira 이슈">
                <TableHead>
                  <TableRow>
                    <TableHeader className="relative"><span className="sr-only">고르기</span></TableHeader>
                    <TableHeader>이슈</TableHeader>
                    <TableHeader>상태</TableHeader>
                    <TableHeader>담당자</TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {page.items.map((issue) => {
                    const on = picked.includes(issue.key);
                    return (
                      <TableRow key={issue.key}>
                        <TableCell>
                          {issue.taskId ? <Tag size="sm" type="gray">가져옴</Tag> : (
                            <Checkbox id={`jira-${issue.key}`} labelText={`${issue.key} 고르기`} hideLabel checked={on} disabled={saving || (!on && full)}
                              onChange={(_, { checked }) => setPicked((now) => (checked ? [...now, issue.key] : now.filter((key) => key !== issue.key)))} />
                          )}
                        </TableCell>
                        <TableCell className="wrap-anywhere">
                          <a className="cds--link" href={issue.url} target="_blank" rel="noreferrer">{issue.key}</a>
                          {issue.type ? <span className="text-xs text-(--cds-text-helper)"> · {issue.type}</span> : null}
                          <span className="block">{issue.title}</span>
                        </TableCell>
                        <TableCell><StatusTag issue={issue} /></TableCell>
                        <TableCell>{issue.assignee ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : loading ? <SkeletonText paragraph lineCount={5} /> : page ? <p className="py-6 text-center text-sm text-(--cds-text-secondary)">조건에 맞는 이슈가 없습니다.</p> : null}
            {page?.nextCursor ? (
              <Button size="sm" kind="tertiary" disabled={loading} onClick={() => { setLoading(true); void read(filter, page); }}>{loading ? "불러오는 중…" : "더 보기"}</Button>
            ) : null}
            {picked.length ? <p className="text-sm" role="status">고른 이슈: {picked.join(", ")}{full ? ` (한 번에 ${JIRA_IMPORT_MAX}건까지)` : ""}</p> : null}
          </>
        )}
      </Stack>
    </Modal>
  );
}

/** 작업에 연결된 Jira 이슈의 지금 상태. 열 때와 새로 고칠 때 Jira에서 읽는다. */
export function JiraStatus({ task, sources, editable, onChange }: { task: TaskDetail; sources: { url: string }[]; editable: boolean; onChange(task: TaskDetail): void }) {
  const taskId = task.id;
  const [filling, setFilling] = useState(false);
  const [notice, setNotice] = useState("");
  const urls = sources.filter(({ url }) => url.includes("/browse/")).map(({ url }) => url).join("\n");
  const [items, setItems] = useState<JiraIssueView[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!urls) return;
    let live = true;
    api<{ items: JiraIssueView[] }>("GET", `/tasks/${taskId}/jira-status`).then((next) => {
      if (!live) return;
      setItems(next.items);
      setError(null);
    }, (failure) => live && setError(failure));
    return () => { live = false; };
  }, [taskId, urls, tick]);
  async function fill() {
    setFilling(true);
    setNotice("");
    try {
      const next = await api<TaskDetail>("POST", `/tasks/${taskId}/jira-description`, { body: { expectedVersion: task.version } });
      if (next.description) onChange(next);
      else setNotice("Jira 이슈에도 설명이 없습니다.");
    } catch (failure) {
      setNotice(failureText(failure));
    } finally {
      setFilling(false);
    }
  }
  if (!urls) return null;
  return (
    <div className="bg-app-surface-muted p-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <strong>Jira 상태</strong>
        <Button kind="ghost" size="sm" onClick={() => setTick((now) => now + 1)}>Jira 상태 새로 고침</Button>
      </div>
      {error ? <p role="alert" className="text-(--cds-text-error)">{failureText(error)}
        {error instanceof ApiFailure && error.code.startsWith("JIRA_ACCOUNT_") ? <> <Link className="cds--link" href="/account#work-accounts">내 계정 열기</Link></> : null}</p> : null}
      {urls.split("\n").map((url) => {
        const issue = items?.find((item) => item.url === url);
        return (
          <p key={url} className="mt-1">
            <a className="cds--link" href={url} target="_blank" rel="noreferrer">{url.split("/").pop()}</a>{" "}
            {issue ? <><StatusTag issue={issue} /> {issue.assignee ?? "담당자 없음"}</> : items ? "상태를 확인할 수 없음" : error ? null : "읽는 중…"}
          </p>
        );
      })}
      {editable && !task.description && <div className="mt-2">
        <p>작업 설명이 비어 있습니다. AI가 원인을 찾을 때 설명을 참고합니다.</p>
        <Button kind="tertiary" size="sm" className="mt-2" disabled={filling} onClick={() => void fill()}>Jira 설명 가져오기</Button>
      </div>}
      {notice && <p role="alert" className="mt-2">{notice}</p>}
    </div>
  );
}
