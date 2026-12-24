"use client";

import { Button, InlineNotification, Select, SelectItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import { ListLoading, LoadError } from "@/components/list-state";
import { api, failureText, TYPE_NAMES } from "@/lib/api";
import type { Project } from "./projects-tab";
import { Empty, useAction, useList, type Named } from "./settings-kit";
import type { Team } from "./teams-tab";

// ── 기본 배정 ───────────────────────────────────────────────────

type Rule = { id: string; project: Named | null; ticketType: string | null; team: Named & { isActive: boolean }; assignee: Named | null };
type RuleRow = { key: string; projectId: string; ticketType: string; teamId: string; assigneeId: string };

const toRows = (items: Rule[]) => items.map((rule) => ({ key: rule.id, projectId: rule.project?.id ?? "", ticketType: rule.ticketType ?? "", teamId: rule.team.id, assigneeId: rule.assignee?.id ?? "" }));

export function RulesTab() {
  const teams = useList<Team>("/admin/teams");
  const projects = useList<Project>("/admin/projects");
  const { run, banner, busy } = useAction();
  const [rows, setRows] = useState<RuleRow[] | null>(null);
  // 서버에서 읽은 규칙. 읽지 못했으면 null 이고, 그동안은 저장할 수 없다(빈 목록으로 덮어쓰지 않는다).
  const [saved, setSaved] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const load = useCallback(
    () =>
      api<{ items: Rule[] }>("GET", "/admin/assignment-rules").then(
        (page) => {
          const next = toRows(page.items);
          setRows(next);
          setSaved(JSON.stringify(next));
          setLoadError("");
        },
        (failure) => setLoadError(failureText(failure)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!rows || saved === null) return loadError ? <LoadError text={loadError} onRetry={() => void load()} /> : <ListLoading />;
  const set = (key: string, patch: Partial<RuleRow>) => setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const combo = (row: RuleRow) => `${row.projectId}:${row.ticketType}`;
  const duplicated = new Set(rows.map(combo).filter((value, index, all) => all.indexOf(value) !== index));
  const missingTeam = rows.some((row) => !row.teamId);
  const dirty = JSON.stringify(rows) !== saved;
  const activeTeams = teams.items.filter((team) => team.isActive);

  async function save() {
    const body = { items: rows!.map((row) => ({ projectId: row.projectId || null, ticketType: row.ticketType || null, teamId: row.teamId, assigneeId: row.assigneeId || null })) };
    await run(async () => {
      const page = await api<{ items: Rule[] }>("PUT", "/admin/assignment-rules", { body });
      const next = toRows(page.items);
      setRows(next);
      setSaved(JSON.stringify(next));
    }, "기본 배정 규칙을 저장했습니다. 다음 접수부터 적용합니다.");
  }

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        새 티켓이 접수되면 아래 규칙으로 팀과 담당자를 정합니다. 프로젝트와 유형이 모두 맞는 규칙, 프로젝트만 맞는 규칙, 유형만 맞는 규칙, 전체 규칙 순으로 하나를 고릅니다. 비활성 팀의 규칙은 건너뛰고, 담당자가 팀 구성원이 아니게 되면 팀만 정합니다.
      </p>
      {teams.error ? <LoadError className="mb-4" text={`팀 목록을 읽지 못했습니다. ${teams.error}`} onRetry={() => void teams.reload()} /> : null}
      {projects.error ? <LoadError className="mb-4" text={`프로젝트 목록을 읽지 못했습니다. ${projects.error}`} onRetry={() => void projects.reload()} /> : null}
      {teams.loaded && !teams.error && activeTeams.length === 0 ? <InlineNotification className="mb-4" kind="info" lowContrast hideCloseButton title="활성 팀이 없습니다." subtitle="팀 탭에서 팀을 먼저 만드세요." /> : null}
      {rows.length === 0 ? <Empty text="규칙이 없습니다. 규칙이 없으면 새 티켓은 미배정으로 들어오고 관리자에게 알립니다." /> : null}
      {rows.length ? (
        <Table size="md" aria-label="기본 배정 규칙">
          <TableHead>
            <TableRow>
              <TableHeader>프로젝트</TableHeader>
              <TableHeader>유형</TableHeader>
              <TableHeader>팀</TableHeader>
              <TableHeader>담당자</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => {
              const team = teams.items.find((t) => t.id === row.teamId);
              const teamChoices = team && !team.isActive ? [...activeTeams, team] : activeTeams;
              const dup = duplicated.has(combo(row));
              return (
                <TableRow key={row.key}>
                  <TableCell>
                    <Select id={`rule-project-${row.key}`} size="sm" labelText="프로젝트" hideLabel value={row.projectId} invalid={dup} invalidText="같은 프로젝트·유형 조합이 이미 있습니다." onChange={(e) => set(row.key, { projectId: e.target.value })}>
                      <SelectItem value="" text="전체" />
                      {projects.items.map((p) => (
                        <SelectItem key={p.id} value={p.id} text={p.isActive ? p.name : `${p.name} (비활성)`} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select id={`rule-type-${row.key}`} size="sm" labelText="유형" hideLabel value={row.ticketType} invalid={dup} onChange={(e) => set(row.key, { ticketType: e.target.value })}>
                      <SelectItem value="" text="전체" />
                      {Object.entries(TYPE_NAMES).map(([code, label]) => (
                        <SelectItem key={code} value={code} text={label} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select
                      id={`rule-team-${row.key}`}
                      size="sm"
                      labelText="팀"
                      hideLabel
                      value={row.teamId}
                      invalid={!row.teamId}
                      invalidText="팀을 고르세요."
                      onChange={(e) => {
                        const next = teams.items.find((t) => t.id === e.target.value);
                        set(row.key, { teamId: e.target.value, ...(next && !next.members.some((m) => m.id === row.assigneeId) ? { assigneeId: "" } : {}) });
                      }}
                    >
                      <SelectItem value="" text="팀 고르기" disabled />
                      {teamChoices.map((t) => (
                        <SelectItem key={t.id} value={t.id} text={t.isActive ? t.name : `${t.name} (비활성)`} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select id={`rule-assignee-${row.key}`} size="sm" labelText="담당자" hideLabel value={row.assigneeId} disabled={!team} onChange={(e) => set(row.key, { assigneeId: e.target.value })}>
                      <SelectItem value="" text="정하지 않음 (팀만)" />
                      {(team?.members ?? []).map((m) => (
                        <SelectItem key={m.id} value={m.id} text={m.name} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Button kind="ghost" size="sm" onClick={() => setRows(rows.filter((r) => r.key !== row.key))}>
                      빼기
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      <div className="mt-4 flex gap-2">
        <Button kind="tertiary" size="md" disabled={activeTeams.length === 0} onClick={() => setRows([...rows, { key: `new-${Math.random()}`, projectId: "", ticketType: "", teamId: activeTeams[0]?.id ?? "", assigneeId: "" }])}>
          규칙 추가
        </Button>
        <Button size="md" disabled={!dirty || duplicated.size > 0 || missingTeam || busy} onClick={() => void save()}>
          전체 저장
        </Button>
        {dirty ? (
          <Button kind="ghost" size="md" onClick={() => setRows(JSON.parse(saved))}>
            되돌리기
          </Button>
        ) : null}
      </div>
    </>
  );
}
