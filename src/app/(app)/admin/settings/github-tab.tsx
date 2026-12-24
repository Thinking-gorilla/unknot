"use client";

import { Button, Checkbox, InlineNotification, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState } from "react";
import { LoadError } from "@/components/list-state";
import { api, ApiFailure, CONFLICT_TEXT, failureText, isConflict } from "@/lib/api";
import { GithubAccounts } from "./github-accounts";
import { Empty, Toolbar, useAction, type Guard } from "./settings-kit";

// ── 외부 서비스 탭의 GitHub 설치와 저장소 허용 (API 명세 14.2) ──────────────────────────────────────

type GitHubRepo = { id: string; fullName: string; isPrivate: boolean; accessible: boolean; allowed: boolean };
type GitHubView = {
  configured: boolean;
  mode: "app" | "token" | null;
  installation: { id: string; accountLogin: string; accountType: string; status: string } | null;
  repositories: GitHubRepo[];
  settingsVersion: number;
};
export type GitHubReturn = { result: "connected" | "failed"; reason?: string };
const INSTALLATION_STATE: Record<string, [string, "green" | "red" | "gray"]> = { active: ["활성", "green"], suspended: ["중지됨", "red"], removed: ["연결 끊김", "gray"] };
const SETUP_FAILURE: Record<string, string> = {
  state: "연결 요청이 만료됐거나 다른 세션에서 시작됐습니다. 이 화면에서 다시 연결해 주세요.",
  auth: "GitHub 사용자 인증을 받지 못했습니다. 설치 중 인증 요청을 허용했는지 확인하고 다시 연결해 주세요.",
  installation: "이 설치에 접근할 수 없거나 다른 조직에 이미 연결된 설치입니다. GitHub에서 설치한 계정을 확인해 주세요.",
  config: "GitHub App 설정이 없어 연결하지 못했습니다.",
};

export function GitHubTab({ guarded, returned, revision }: { guarded: Guard; returned?: GitHubReturn; /** App 설정이 바뀌면 다시 읽는다. */ revision: number }) {
  const [view, setView] = useState<GitHubView | null>(null);
  const [loadError, setLoadError] = useState("");
  // 고친 허용 목록. null 이면 서버 값 그대로.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { run, banner } = useAction();
  const [back] = useState(returned);

  const load = useCallback(
    () =>
      api<GitHubView>("GET", "/admin/github/installation").then(
        (next) => {
          setView(next);
          setPicked(null);
          setLoadError("");
        },
        (failure) => setLoadError(failureText(failure)),
      ),
    [],
  );
  useEffect(() => {
    void load();
    // 복귀 결과는 한 번만 보여 준다. 새로 고쳐도 다시 뜨지 않게 주소에서 지운다.
    if (returned) window.history.replaceState(null, "", "/admin/settings?tab=services");
  }, [load, returned, revision]);

  const busyRun = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const ok = await run(action, done);
    setBusy(false);
    return ok;
  };

  if (!view) return loadError ? <LoadError text={loadError} onRetry={() => void load()} /> : <SkeletonText paragraph lineCount={4} />;
  const installation = view.installation;
  const byToken = view.mode === "token";
  const allowed = picked ?? new Set(view.repositories.filter((r) => r.allowed).map((r) => r.id));
  const changed = picked !== null && (view.repositories.some((r) => r.allowed !== picked.has(r.id)));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const start = () =>
    busyRun(async () => {
      const { url } = await api<{ url: string }>("POST", "/admin/github/installations/start");
      window.location.assign(url);
    }, "GitHub으로 이동합니다.");
  const save = () =>
    busyRun(async () => {
      // 접근이 끊긴 저장소는 허용할 수 없다(서버가 422로 거절한다).
      const ids = view.repositories.filter((r) => r.accessible && allowed.has(r.id)).map((r) => r.id);
      try {
        setView(await guarded(() => api<GitHubView>("PUT", "/admin/github/installation/repositories", { body: { settingsVersion: view.settingsVersion, repositoryIds: ids } })));
        setPicked(null);
      } catch (failure) {
        if (!isConflict(failure)) throw failure;
        await load();
        throw new ApiFailure(409, "VERSION_CONFLICT", CONFLICT_TEXT);
      }
    }, "사용할 저장소를 저장했습니다.");

  return (
    <>
      {back?.result === "connected" ? (
        <InlineNotification className="mb-4" kind="success" lowContrast title="GitHub App을 연결했습니다." subtitle="아래에서 이관에 쓸 저장소를 허용하세요." />
      ) : back?.result === "failed" ? (
        <InlineNotification className="mb-4" kind="error" lowContrast title="GitHub App을 연결하지 못했습니다." subtitle={`${SETUP_FAILURE[back.reason ?? ""] ?? "다시 시도해 주세요."} 기존 설정은 그대로입니다.`} />
      ) : null}
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        {byToken
          ? "담당자가 티켓을 GitHub 이슈로 이관하고, 코드를 분석하고, PR을 확인합니다. 토큰이 접근할 수 있는 저장소 가운데 쓸 것만 허용합니다. 토큰을 바꾸거나 연결을 해제하려면 위 표를 쓰세요."
          : "담당자가 티켓을 GitHub 이슈로 이관하고, 이슈와 PR 진행을 티켓에서 봅니다. 저장소가 있는 GitHub 조직에 App을 설치하고, 그 설치가 접근할 수 있는 저장소 가운데 쓸 것만 허용합니다."}
      </p>
      <Toolbar>
        {view.configured && !byToken ? (
          <Button size="md" kind={installation ? "tertiary" : "primary"} disabled={busy} onClick={() => void start()}>
            {installation ? "다른 설치로 다시 연결" : "GitHub App 설치"}
          </Button>
        ) : null}
        {installation && view.configured ? (
          <Button size="md" kind="ghost" disabled={busy} onClick={() => void busyRun(async () => setView(await api<GitHubView>("POST", "/admin/github/installation/sync")), "GitHub에서 저장소 목록을 다시 읽었습니다.")}>
            저장소 다시 읽기
          </Button>
        ) : null}
        {installation && !byToken ? (
          <Button size="md" kind="danger--ghost" disabled={busy} onClick={() => setConfirming(true)}>
            연결 끊기
          </Button>
        ) : null}
      </Toolbar>

      {installation ? (
        <>
          <dl className="mb-6 flex flex-wrap gap-x-10 gap-y-2 text-sm">
            <div>
              <dt className="text-xs text-(--cds-text-helper)">{byToken ? "토큰 계정" : "설치 계정"}</dt>
              <dd className="font-mono">{installation.accountLogin}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--cds-text-helper)">계정 종류</dt>
              <dd>{installation.accountType === "Organization" ? "조직" : installation.accountType === "User" ? "개인" : installation.accountType}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--cds-text-helper)">상태</dt>
              <dd>
                <Tag size="sm" type={INSTALLATION_STATE[installation.status]?.[1] ?? "gray"}>
                  {INSTALLATION_STATE[installation.status]?.[0] ?? installation.status}
                </Tag>
              </dd>
            </div>
          </dl>
          {installation.status === "suspended" ? (
            <InlineNotification className="mb-4" kind="warning" lowContrast hideCloseButton title="GitHub에서 설치가 중지됐습니다." subtitle="다시 켤 때까지 새 이관을 할 수 없습니다." />
          ) : null}
          <h3 className="mb-2 text-base font-semibold">사용할 저장소</h3>
          {view.repositories.length === 0 ? (
            <Empty text={byToken ? "이 토큰이 접근할 수 있는 저장소가 없습니다. 토큰의 Resource owner와 고른 저장소, 조직의 승인 여부를 확인한 뒤 다시 읽어 주세요." : "이 설치가 접근할 수 있는 저장소가 없습니다. GitHub에서 설치의 저장소 접근을 고친 뒤 다시 읽어 주세요."} />
          ) : (
            <Table size="md" aria-label="사용할 저장소">
              <TableHead>
                <TableRow>
                  <TableHeader>허용</TableHeader>
                  <TableHeader>저장소</TableHeader>
                  <TableHeader>공개 범위</TableHeader>
                  <TableHeader>접근</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {view.repositories.map((repo) => (
                  <TableRow key={repo.id}>
                    <TableCell>
                      <Checkbox
                        id={`repo-${repo.id}`}
                        labelText={`${repo.fullName} 허용`}
                        hideLabel
                        disabled={!repo.accessible}
                        checked={repo.accessible && allowed.has(repo.id)}
                        onChange={(_, { checked }) => toggle(repo.id, checked)}
                      />
                    </TableCell>
                    <TableCell className="font-mono">{repo.fullName}</TableCell>
                    <TableCell>{repo.isPrivate ? "비공개" : "공개"}</TableCell>
                    <TableCell>
                      {repo.accessible ? (
                        <Tag size="sm" type="green">
                          접근 가능
                        </Tag>
                      ) : (
                        <Tag size="sm" type="red">
                          접근 끊김
                        </Tag>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {view.repositories.length ? (
            <div className="mt-4 flex gap-2">
              <Button size="md" disabled={busy || !changed} onClick={() => void save()}>
                저장
              </Button>
              {changed ? (
                <Button size="md" kind="ghost" onClick={() => setPicked(null)}>
                  되돌리기
                </Button>
              ) : null}
            </div>
          ) : null}
          <p className="mt-2 text-xs text-(--cds-text-helper)">허용을 풀면 그 저장소를 쓰는 프로젝트는 새 이관을 할 수 없습니다.{byToken ? "" : " 이미 연결된 이슈의 진행은 계속 받아 옵니다."} 저장은 비밀번호를 다시 확인합니다.</p>
        </>
      ) : (
        <Empty text={view.configured ? byToken ? "저장소 목록이 없습니다. 위 표의 변경에서 토큰을 다시 넣어 주세요." : "연결된 GitHub App 설치가 없습니다." : "위 표에서 GitHub를 먼저 연결해 주세요."} />
      )}

      {installation ? <GithubAccounts /> : null}

      <Modal
        open={confirming}
        danger
        size="sm"
        modalHeading="GitHub 연결 끊기"
        primaryButtonText="연결 끊기"
        secondaryButtonText="취소"
        primaryButtonDisabled={busy}
        onRequestClose={() => setConfirming(false)}
        onRequestSubmit={async () => {
          const ok = await busyRun(async () => setView(await guarded(() => api<GitHubView>("POST", "/admin/github/installation/disconnect"))), "GitHub 연결을 끊었습니다.");
          if (ok) setConfirming(false);
        }}
      >
        <p className="text-sm">
          unknot에서 이 설치를 끊습니다. 새 이관을 할 수 없고, GitHub 쪽 설치는 지우지 않습니다. 완전히 지우려면 GitHub의 설정에서 App을 제거하세요. 비밀번호를 다시 확인합니다.
        </p>
      </Modal>
    </>
  );
}
