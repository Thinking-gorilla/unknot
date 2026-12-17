"use client";

import { Button, InlineNotification, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, failureText } from "@/lib/api";
import { RELEASE_STATUS_LABELS, type ReleaseGroup, type ReleaseStatus } from "@/lib/release-plans";

type Page = { items: ReleaseGroup[]; nextCursor: string | null };
const TAG_TYPES: Record<ReleaseStatus, "gray" | "red" | "green" | "purple"> = {
  pending: "gray", failed: "red", deployed: "green", rolled_back: "red", scope_changed: "purple",
};

export function ReleaseGroups({ projectId }: { projectId: string }) {
  const [page, setPage] = useState<Page | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const path = `/projects/${projectId}/release-groups`;

  useEffect(() => {
    let live = true;
    api<Page>("GET", path).then(
      (next) => { if (live) setPage(next); },
      (error) => { if (live) setFailure(failureText(error)); },
    );
    return () => { live = false; };
  }, [path]);

  async function load(cursor: string | null) {
    setBusy(true);
    setFailure("");
    try {
      const next = await api<Page>("GET", cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path);
      setPage((current) => ({ items: cursor ? [...(current?.items ?? []), ...next.items] : next.items, nextCursor: next.nextCursor }));
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">릴리스 그룹</h2>
        <Button kind="ghost" size="sm" disabled={busy} onClick={() => void load(null)}>새로고침</Button>
      </div>
      {failure ? <InlineNotification kind="error" lowContrast hideCloseButton title={failure} /> : null}
      {!page && !failure ? <SkeletonText paragraph lineCount={3} /> : null}
      {page?.items.length === 0 ? <p className="text-sm text-(--cds-text-secondary)">저장소 릴리스 계획에 같은 그룹 이름을 지정하면 여기에 함께 표시됩니다.</p> : null}
      {page?.items.map((group) => {
        const total = group.repositories.length;
        const stage = group.repositories.filter((repo) => repo.stage?.status === "deployed").length;
        const prod = group.repositories.filter((repo) => repo.prod?.status === "deployed").length;
        return (
          <article key={group.name} className="border border-(--cds-border-subtle-00) bg-app-surface p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="break-all font-semibold">{group.name}</h3>
              <div>
                <Tag size="sm" type={stage === total ? "green" : "gray"}>stage {stage}/{total} 배포 확인</Tag>
                <Tag size="sm" type={prod === total ? "green" : "gray"}>prod {prod}/{total} 배포 확인</Tag>
              </div>
            </div>
            <div className="overflow-x-auto">
              <Table size="sm" aria-label={`${group.name} 저장소별 배포 상태`}>
                <TableHead>
                  <TableRow><TableHeader>저장소</TableHeader><TableHeader>stage</TableHeader><TableHeader>prod</TableHeader></TableRow>
                </TableHead>
                <TableBody>
                  {group.repositories.map((repo) => (
                    <TableRow key={repo.repositoryId}>
                      <TableCell>
                        <Link className="cds--link" href={`/ops/projects/${projectId}/repositories/${repo.repositoryId}?tab=releases`}>{repo.repositoryName}</Link>
                      </TableCell>
                      {([repo.stage, repo.prod]).map((plan, index) => (
                        <TableCell key={index}>{plan ? <>{plan.name} <Tag size="sm" type={TAG_TYPES[plan.status]}>{RELEASE_STATUS_LABELS[plan.status]}</Tag></> : "계획 없음"}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </article>
        );
      })}
      {page?.nextCursor ? <Button size="sm" kind="ghost" disabled={busy} onClick={() => void load(page.nextCursor)}>그룹 더 보기</Button> : null}
    </section>
  );
}
