"use client";

import { Button, Checkbox, InlineLoading, InlineNotification, Select, SelectItem, SkeletonText, Stack, Tag } from "@carbon/react";
import Link from "next/link";
import { useEffect, useEffectEvent, useState } from "react";
import { Modal } from "@/components/app-modal";
import type { FoundFolder, PcView } from "@/lib/agent";
import { api, dateTime, failureText } from "@/lib/api";

type Folder = PcView["folders"][number];
type Item = { path: string; verify: string | null };
const same = (a = "", b = "") => a.toLowerCase() === b.toLowerCase();
const NONE = "";

/** PC에서 찾은 저장소 가운데 등록할 것을 고른다. */
function FoundModal({ pc, repositories, onClose, onSubmit }: { pc: PcView; repositories: string[]; onClose: () => void; onSubmit: (items: Item[]) => void }) {
  const request = pc.request!;
  const found = request.found ?? [];
  const mine = (item: FoundFolder) => repositories.some((repo) => same(repo, item.repo));
  const already = (item: FoundFolder) => pc.folders.some((folder) => folder.path === item.path && !folder.error);
  const sorted = [...found].sort((a, b) => Number(mine(b)) - Number(mine(a)));
  // 같은 저장소가 여러 번 나오면 처음 것만 미리 고른다.
  const [chosen, setChosen] = useState(() => new Set(sorted.filter((item, i) => mine(item) && !already(item) && sorted.findIndex((other) => same(other.repo, item.repo)) === i).map(({ path }) => path)));
  const [verify, setVerify] = useState<Record<string, string>>({});
  const picked = sorted.filter(({ path }) => chosen.has(path));
  const doubled = picked.some((item, i) => picked.findIndex((other) => same(other.repo, item.repo)) !== i);
  return (
    <Modal open size="md" modalHeading="등록할 저장소 폴더" primaryButtonText={`${picked.length}개 등록`} secondaryButtonText="취소"
      primaryButtonDisabled={!picked.length || picked.length > 30 || doubled} onRequestClose={onClose}
      onRequestSubmit={() => onSubmit(picked.map(({ path, commands }) => ({ path, verify: (verify[path] ?? commands[0]) || null })))}>
      <Stack gap={5}>
        <p className="text-sm">{pc.name}에서 찾은 저장소입니다. 등록하면 이 폴더의 코드를 읽어 원인을 찾고, 내가 실행할 때만 수정합니다. 검증 명령은 <strong>코드 검증</strong>을 실행할 때 이 PC에서 돌아갑니다.</p>
        {request.limited ? <InlineNotification kind="warning" lowContrast hideCloseButton title="항목이 많아 일부만 찾았습니다. 빠진 저장소는 더 좁은 폴더를 골라 다시 찾으세요." /> : null}
        {doubled ? <InlineNotification kind="error" lowContrast hideCloseButton title="같은 저장소는 폴더를 하나만 고르세요." /> : null}
        <ul className="border border-(--cds-border-subtle-00) text-sm">
          {sorted.map((item, i) => {
            const old = pc.folders.find((folder) => same(folder.repo, item.repo) && folder.path !== item.path);
            return (
              <li key={item.path} className="grid gap-3 px-4 py-3 not-first:border-t not-first:border-(--cds-border-subtle-00) sm:grid-cols-[1fr_14rem]">
                <div className="min-w-0 wrap-anywhere">
                  <Checkbox id={`found-${i}`} labelText={item.repo} checked={chosen.has(item.path)} disabled={already(item)} onChange={(_, { checked }) => setChosen((now) => {
                    const next = new Set(now);
                    if (checked) next.add(item.path); else next.delete(item.path);
                    return next;
                  })} />
                  <p className="text-xs text-(--cds-text-secondary)">{item.path}{already(item) ? " · 이미 등록함" : mine(item) ? "" : " · 이 프로젝트에 연결되지 않은 저장소"}</p>
                  {old && chosen.has(item.path) ? <p className="text-xs">지금 폴더 {old.path} 대신 등록합니다.</p> : null}
                </div>
                <Select id={`found-verify-${i}`} size="sm" labelText="검증 명령" disabled={!chosen.has(item.path)} value={verify[item.path] ?? item.commands[0] ?? NONE} onChange={(event) => setVerify({ ...verify, [item.path]: event.target.value })}>
                  <SelectItem value={NONE} text="없음" />
                  {item.commands.map((command) => <SelectItem key={command} value={command} text={command} />)}
                </Select>
              </li>
            );
          })}
        </ul>
        {request.skipped ? <p className="text-xs text-(--cds-text-secondary)">GitHub origin이 없거나 읽을 수 없는 폴더 {request.skipped}개는 뺐습니다.</p> : null}
      </Stack>
    </Modal>
  );
}

/** SCR-22 연동 탭의 내 PC와 저장소 폴더(화면 설계 26장). 폴더 선택 창은 PC의 에이전트가 띄운다. */
export function LocalFolders({ repositories }: { repositories: string[] }) {
  const [pcs, setPcs] = useState<PcView[] | null>(null);
  const [pcId, setPcId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // 이 화면에서 보낸 요청의 결과만 창으로 띄운다. 다른 탭에서 보낸 것은 그 탭이 맡는다.
  const [asked, setAsked] = useState("");
  const pc = pcs?.find(({ id }) => id === pcId) ?? pcs?.find(({ online }) => online) ?? pcs?.[0];
  const request = pc?.request ?? null;
  const waiting = !!pc?.online && (request?.state === "waiting" || request?.state === "running");
  const refresh = useEffectEvent(async () => {
    try {
      setPcs((await api<{ pcs: PcView[] }>("GET", "/me/pcs")).pcs);
    } catch (failure) {
      if (!pcs) setError(failureText(failure));
    }
  });
  useEffect(() => {
    const read = () => { if (document.visibilityState === "visible") void refresh(); };
    const first = window.setTimeout(read, 0);
    const timer = window.setInterval(read, waiting ? 1500 : 5000);
    document.addEventListener("visibilitychange", read);
    return () => { window.clearTimeout(first); window.clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, [waiting]);

  async function send(body: { kind: "find" | "cancel" } | { kind: "add"; items: Item[] } | { kind: "verify"; path: string; verify: string | null } | { kind: "remove"; path: string }) {
    if (!pc || busy) return;
    setBusy(true);
    setError("");
    try {
      const { id } = await api<{ id: string | null }>("POST", `/me/pcs/${pc.id}/requests`, { body });
      setAsked(id ?? "");
      setPcs((await api<{ pcs: PcView[] }>("GET", "/me/pcs")).pcs);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || waiting || !pc?.online;
  const result = asked && request?.id === asked ? request : null;
  const others = pc?.folders.filter((folder) => !repositories.some((repo) => same(repo, folder.repo))) ?? [];

  const row = (key: string, name: string, folder?: Folder) => (
    <li key={key} className="flex flex-wrap items-end justify-between gap-3 px-4 py-3 not-first:border-t not-first:border-(--cds-border-subtle-00)">
      <div className="min-w-0 flex-1 basis-60 wrap-anywhere">
        <p className="font-semibold">{name} {folder ? folder.error ? <Tag size="sm" type="red">사용할 수 없음</Tag> : <Tag size="sm" type="green">등록함</Tag> : <Tag size="sm" type="gray">폴더 없음</Tag>}</p>
        {folder ? <p className="text-xs text-(--cds-text-secondary)">{folder.path}</p> : null}
        {folder?.error ? <p className="text-xs text-(--cds-text-error)">{folder.error}</p> : null}
      </div>
      {folder ? (
        <div className="flex flex-wrap items-end gap-2">
          {folder.error ? null : (
            <Select id={`verify-${key}`} size="sm" labelText="검증 명령" disabled={disabled} value={folder.verify ?? NONE} onChange={(event) => void send({ kind: "verify", path: folder.path, verify: event.target.value || null })}>
              <SelectItem value={NONE} text="없음" />
              {[...new Set([...(folder.verify ? [folder.verify] : []), ...folder.commands])].map((command) => <SelectItem key={command} value={command} text={command} />)}
            </Select>
          )}
          <Button size="sm" kind="ghost" disabled={disabled} onClick={() => void send({ kind: "remove", path: folder.path })}>등록 해제</Button>
        </div>
      ) : null}
    </li>
  );

  return (
    <section id="local-folders" className="mb-8 mt-8 scroll-mt-16">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">내 PC의 저장소 폴더</h2>
          <p className="text-xs text-(--cds-text-secondary)">원인 찾기와 코드 수정에 쓸 폴더입니다. 나에게만 보이고 다른 프로젝트에서도 함께 씁니다.</p>
        </div>
        {pc ? <Button size="md" kind="tertiary" disabled={disabled} onClick={() => void send({ kind: "find" })}>폴더에서 찾기</Button> : null}
      </div>
      <Stack gap={4}>
        {error ? <InlineNotification kind="error" lowContrast title={error} role="alert" onCloseButtonClick={() => setError("")} /> : null}
        {result && result.message && (result.state === "failed" || result.state === "cancelled") ? <InlineNotification key={result.id} kind={result.state === "failed" ? "error" : "info"} lowContrast title={result.message} role="status" onCloseButtonClick={() => setAsked("")} /> : null}
        {waiting ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <InlineLoading className="w-auto" description={request?.kind === "find" ? `${pc!.name}에 뜬 폴더 선택 창에서 저장소 폴더나 상위 폴더를 고르세요. 창이 안 보이면 다른 창 뒤를 확인하세요.` : "PC에 반영하고 있습니다."} />
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => void send({ kind: "cancel" })}>취소</Button>
          </div>
        ) : null}
        {!pcs ? (error ? null : <SkeletonText paragraph lineCount={3} />) : (
          <>
            {pcs.length > 1 ? (
              <Select id="local-pc" labelText="PC" value={pc?.id} disabled={busy} onChange={(event) => { setPcId(event.target.value); setAsked(""); }}>
                {pcs.map((item) => <SelectItem key={item.id} value={item.id} text={`${item.name} · ${item.online ? "연결됨" : "꺼짐"}`} />)}
              </Select>
            ) : pc ? <p className="text-sm"><strong>{pc.name}</strong> <Tag size="sm" type={pc.online ? "green" : "gray"}>{pc.online ? "연결됨" : "꺼짐"}</Tag></p> : null}
            {!pc?.online ? (
              <div className="space-y-2 bg-app-surface-muted p-4 text-sm">
                <p><strong>{pc ? "PC의 에이전트가 꺼져 있습니다." : "연결된 PC가 없습니다."}</strong>{pc ? ` 마지막 연결 ${dateTime(pc.seenAt)}` : ""}</p>
                {pc ? null : <p>① <Link className="cds--link" href="/account">내 계정</Link>의 개인 토큰에서 프로젝트 읽기·쓰기와 MCP 사용을 허용한 토큰을 만듭니다.</p>}
                <p>{pc ? "" : "② "}PC의 Unknot 폴더에서 아래 명령을 실행하고 창을 열어 둡니다.{pc ? "" : " 처음에만 주소와 토큰을 묻습니다."}</p>
                <code>pnpm agent --server {window.location.origin}</code>
              </div>
            ) : null}
            {pc ? (
              repositories.length ? <ul className="border border-(--cds-border-subtle-00) text-sm">{repositories.map((repo) => row(repo, repo, pc.folders.find((folder) => same(folder.repo, repo))))}</ul>
                : <p className="text-sm">위의 GitHub 저장소를 먼저 연결하면 저장소마다 내 PC의 폴더가 나타납니다.</p>
            ) : null}
            {others.length ? (
              <details className="text-sm">
                <summary className="cursor-pointer">이 프로젝트에 연결되지 않은 폴더 {others.length}개</summary>
                <ul className="mt-2 border border-(--cds-border-subtle-00)">{others.map((folder) => row(folder.path, folder.repo ?? "확인할 수 없는 저장소", folder))}</ul>
              </details>
            ) : null}
          </>
        )}
      </Stack>
      {pc && result?.kind === "find" && result.state === "done" ? <FoundModal key={result.id} pc={pc} repositories={repositories} onClose={() => setAsked("")} onSubmit={(items) => void send({ kind: "add", items })} /> : null}
    </section>
  );
}
