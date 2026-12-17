"use client";

import { InlineNotification, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tile } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AGE_NAMES, api, failureText, STATUS_NAMES, TYPE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

type Counts = Record<string, number>;
type Summary = {
  computedAt: string;
  timezone: string;
  statusByTeam: { team: { id: string; name: string } | null; counts: Counts }[];
  now: { open: number; unassigned: number; waiting: number; slaWarning?: number; slaBreached?: number };
  age: Counts;
  today: { created: number; resolved: number };
  last7Days: { date: string; created: number; resolved: number }[];
  blocked: { pendingDrafts: number; reopenRequests: number; transfers?: number };
  byAssignee: { assignee: { id: string; name: string }; counts: Counts }[];
  links: {
    open: string;
    unassigned: string;
    waiting: string;
    age: Record<string, string>;
    createdToday: string;
    resolvedToday: string;
    pendingDrafts: string;
    reopenRequests: string;
    transfers?: string;
    slaWarning?: string;
    slaBreached?: string;
  };
};

const OPEN_STATUSES = ["new", "in_progress", "waiting_for_requester"];
const REFRESH_MS = 60_000;

/** API 가 준 목록 조건(/tickets?…)을 담당자 목록 화면 주소로 바꾼다. 거르기 이름은 같다. */
const toList = (link: string) => link.replace(/^\/tickets/, "/ops/tickets");
/** 운영 현황의 기본 조건(scope·팀·고객사·유형)에 칸별 조건을 더한 목록 주소. */
function listWith(base: string, change: Record<string, string | null>) {
  const params = new URLSearchParams(base.split("?")[1] ?? "");
  for (const [key, value] of Object.entries(change)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  return `/ops/tickets?${params}`;
}

function Count({ value, href, zero = "0" }: { value: number; href: string; zero?: string }) {
  return (
    <Link className="cds--link tabular-nums" href={href}>
      {value === 0 ? zero : value}
    </Link>
  );
}

function Card({ title, value, href, note, alert }: { title: string; value: number; href: string; note?: string; alert?: "warning" | "danger" }) {
  // 0보다 크면 주의(노랑) 또는 위험(빨강) 띠로 눈에 띄게 한다.
  const tone = value > 0 && alert ? (alert === "danger" ? "border-l-4 border-(--cds-support-error)" : "border-l-4 border-(--cds-support-warning)") : "";
  return (
    <Tile className={`flex-1 min-w-40 ${tone}`}>
      <p className="text-sm text-(--cds-text-secondary)">{title}</p>
      <Link className={`mt-2 block text-4xl font-semibold tabular-nums hover:underline ${value > 0 && alert === "danger" ? "text-app-danger" : "text-(--cds-link-primary)"}`} href={href}>
        {value === 0 ? "없음" : value}
      </Link>
      {note ? <p className="mt-1 text-xs text-(--cds-text-helper)">{note}</p> : null}
    </Tile>
  );
}

function Section({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`border border-(--cds-border-subtle-00) p-4 ${className}`}>
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Bar({ value, max, color = "bg-app-chart-info" }: { value: number; max: number; color?: string }) {
  return (
    <div className="h-3 flex-1 bg-app-track-neutral" aria-hidden>
      <div className={`h-3 ${color}`} style={{ width: `${max ? Math.round((value / max) * 100) : 0}%` }} />
    </div>
  );
}

/** SCR-44 운영 현황(F-26). 조회만 하고, 숫자를 누르면 같은 조건의 티켓 목록이 열린다. */
export function Dashboard() {
  const { options, staff } = useTicketOptions();
  const [filters, setFilters] = useState({ team: "", customer: "", type: "" });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    return api<Summary>("GET", `/queue-summary?${params}`, { redirectOnAuth: false }).then(
      (data) => {
        setSummary(data);
        setError("");
      },
      (failure) => setError(failureText(failure)),
    );
  }, [filters]);
  useEffect(() => {
    void load();
    // 1분마다 다시 부른다(FSD F-26). 화면이 가려져 있으면 건너뛴다.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const set = (patch: Partial<typeof filters>) => setFilters((current) => ({ ...current, ...patch }));
  const at = summary ? new Date(summary.computedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", timeZone: summary.timezone }) : null;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Select id="dash-team" labelText="팀" size="md" value={filters.team} onChange={(e) => set({ team: e.target.value })}>
            <SelectItem value="" text="전체" />
            <SelectItem value="none" text="팀 미지정" />
            {staff.teams.map((t) => (
              <SelectItem key={t.id} value={t.id} text={t.name} />
            ))}
          </Select>
        </div>
        <div className="w-44">
          <Select id="dash-customer" labelText="고객사" size="md" value={filters.customer} onChange={(e) => set({ customer: e.target.value })}>
            <SelectItem value="" text="전체" />
            <SelectItem value="none" text="고객사 없음" />
            {(options?.customers ?? []).map((c) => (
              <SelectItem key={c.id} value={c.id} text={c.name} />
            ))}
          </Select>
        </div>
        <div className="w-44">
          <Select id="dash-type" labelText="유형" size="md" value={filters.type} onChange={(e) => set({ type: e.target.value })}>
            <SelectItem value="" text="전체" />
            {Object.entries(TYPE_NAMES).map(([code, name]) => (
              <SelectItem key={code} value={code} text={name} />
            ))}
          </Select>
        </div>
        <p className="ml-auto text-sm text-(--cds-text-secondary)" aria-live="polite">
          {at ? `${at} 기준 · 1분마다 갱신` : null}
        </p>
      </div>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} subtitle={summary ? "마지막으로 받은 숫자를 보여 주고 있습니다." : undefined} role="alert" /> : null}
      {!summary ? (
        error ? null : <SkeletonText paragraph lineCount={8} />
      ) : (
        <Body summary={summary} />
      )}
    </div>
  );
}

function Body({ summary: s }: { summary: Summary }) {
  const { links } = s;
  const teamRows = [...s.statusByTeam].sort((a, b) => (a.team ? (b.team ? a.team.name.localeCompare(b.team.name, "ko") : -1) : 1));
  const assigneeRows = [...s.byAssignee].sort((a, b) => a.assignee.name.localeCompare(b.assignee.name, "ko"));
  const ageMax = Math.max(1, ...Object.values(s.age));
  const dayMax = Math.max(1, ...s.last7Days.flatMap((d) => [d.created, d.resolved]));
  const sum = (counts: Counts) => OPEN_STATUSES.reduce((total, status) => total + (counts[status] ?? 0), 0);
  const day = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", weekday: "short" });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-4">
        <Card title="미처리" value={s.now.open} href={toList(links.open)} note="해결·종료가 아닌 티켓" />
        <Card title="미배정" value={s.now.unassigned} href={toList(links.unassigned)} note="담당자가 없는 미처리 티켓" />
        <Card title="답변 대기" value={s.now.waiting} href={toList(links.waiting)} note="요청자의 답을 기다리는 티켓" />
        <Card title="SLA 임박" value={s.now.slaWarning ?? 0} href={toList(links.slaWarning ?? "/tickets?open=true&sla=warning")} note="경고 구간에 들어선 기한이 있는 티켓" alert="warning" />
        <Card title="SLA 초과" value={s.now.slaBreached ?? 0} href={toList(links.slaBreached ?? "/tickets?open=true&sla=breached")} note="기한을 넘긴 미처리 티켓" alert="danger" />
        <Card title="오늘 접수" value={s.today.created} href={toList(links.createdToday)} />
        <Card title="오늘 해결" value={s.today.resolved} href={toList(links.resolvedToday)} />
        <Card title="이관 확인 필요" value={s.blocked.transfers ?? 0} href={toList(links.transfers ?? "/tickets?open=true&transfer=attention")} note="GitHub 이관이 실패했거나 확인이 필요한 티켓" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="상태·팀별 미처리">
          {teamRows.length ? (
            <Table size="sm" aria-label="상태·팀별 미처리">
              <TableHead>
                <TableRow>
                  <TableHeader>팀</TableHeader>
                  {OPEN_STATUSES.map((status) => (
                    <TableHeader key={status}>{STATUS_NAMES[status]}</TableHeader>
                  ))}
                  <TableHeader>합계</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {teamRows.map((row) => {
                  const team = row.team?.id ?? "none";
                  return (
                    <TableRow key={team}>
                      <TableCell>{row.team?.name ?? "팀 미지정"}</TableCell>
                      {OPEN_STATUSES.map((status) => (
                        <TableCell key={status}>
                          <Count value={row.counts[status] ?? 0} href={listWith(links.open, { team, open: null, status })} />
                        </TableCell>
                      ))}
                      <TableCell className="font-semibold">
                        <Count value={sum(row.counts)} href={listWith(links.open, { team })} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-(--cds-text-secondary)">미처리 티켓이 없습니다.</p>
          )}
        </Section>

        <Section title="접수 후 경과 (미처리)">
          <ul className="flex flex-col gap-2">
            {Object.keys(AGE_NAMES).map((bucket) => (
              <li key={bucket} className="flex items-center gap-3 text-sm">
                <span className="w-20 shrink-0">{AGE_NAMES[bucket]}</span>
                <Bar value={s.age[bucket] ?? 0} max={ageMax} color={bucket === "7to30d" || bucket === "gte30d" ? "bg-app-chart-danger" : "bg-app-chart-info"} />
                <span className="w-10 shrink-0 text-right">
                  <Count value={s.age[bucket] ?? 0} href={toList(links.age[bucket])} />
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="최근 7일 접수·해결">
          <ul className="flex flex-col gap-2">
            {s.last7Days.map((row) => (
              <li key={row.date} className="grid grid-cols-[5.5rem_1fr] items-center gap-x-3 text-sm">
                <span className="row-span-2">{day(row.date)}</span>
                <div className="flex items-center gap-2">
                  <Bar value={row.created} max={dayMax} />
                  <span className="w-16 shrink-0 text-right text-xs">
                    접수 <Count value={row.created} href={listWith(links.open, { open: null, createdOn: row.date })} />
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Bar value={row.resolved} max={dayMax} color="bg-app-chart-success" />
                  <span className="w-16 shrink-0 text-right text-xs">
                    해결 <Count value={row.resolved} href={listWith(links.open, { open: null, resolvedOn: row.date })} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="막힌 흐름">
          <ul className="text-sm">
            <li className="flex items-center justify-between border-b border-(--cds-border-subtle-00) py-2">
              <span>답변 초안 승인 대기</span>
              <Count value={s.blocked.pendingDrafts} href={toList(links.pendingDrafts)} />
            </li>
            <li className="flex items-center justify-between py-2">
              <span>재오픈 요청</span>
              <Count value={s.blocked.reopenRequests} href={toList(links.reopenRequests)} />
            </li>
          </ul>
        </Section>
      </div>

      <Section title="담당자별 보유 (미처리)">
        {assigneeRows.length ? (
          <Table size="sm" aria-label="담당자별 보유">
            <TableHead>
              <TableRow>
                <TableHeader>담당자</TableHeader>
                {OPEN_STATUSES.map((status) => (
                  <TableHeader key={status}>{STATUS_NAMES[status]}</TableHeader>
                ))}
                <TableHeader>합계</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {assigneeRows.map((row) => (
                <TableRow key={row.assignee.id}>
                  <TableCell>{row.assignee.name}</TableCell>
                  {OPEN_STATUSES.map((status) => (
                    <TableCell key={status}>
                      <Count value={row.counts[status] ?? 0} href={listWith(links.open, { assignee: row.assignee.id, open: null, status })} />
                    </TableCell>
                  ))}
                  <TableCell className="font-semibold">
                    <Count value={sum(row.counts)} href={listWith(links.open, { assignee: row.assignee.id })} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-(--cds-text-secondary)">담당자가 정해진 미처리 티켓이 없습니다.</p>
        )}
      </Section>
    </div>
  );
}
