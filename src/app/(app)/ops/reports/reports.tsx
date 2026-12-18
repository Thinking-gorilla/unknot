"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { Button, InlineNotification, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextInput, Tile, Toggle } from "@carbon/react";
import { Download } from "@carbon/icons-react";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, CHANNEL_NAMES, failureText, PRIORITY_NAMES, TYPE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

type Stat = { count: number; medianMinutes: number | null; averageMinutes: number | null; p90Minutes: number | null };
type Sla = { decided: number; met: number; rate: number | null };
type Group = {
  key: string | null;
  name: string | null;
  created: number;
  resolved: number;
  firstResponseMedianMinutes: number | null;
  resolutionMedianMinutes: number | null;
  slaDecided: number;
  slaMet: number;
  slaRate: number | null;
};
type Report = {
  computedAt: string;
  timezone: string;
  period: { from: string; to: string; days: number };
  totals: { created: number; resolved: number; reopened: number; reopenRate: number | null };
  firstResponse: Stat;
  resolution: Stat & { averageWaitingMinutes: number | null };
  sla: { response: Sla; resolution: Sla };
  devLeadTime: { count: number; medianMinutes: number | null };
  trend: { bucket: "day" | "week"; items: { start: string; created: number; resolved: number }[] };
  groupBy: string;
  groups: Group[];
};

const GROUPS: [string, string][] = [
  ["team", "팀"],
  ["assignee", "담당자"],
  ["customer", "고객사"],
  ["type", "유형"],
  ["priority", "우선순위"],
  ["channel", "접수 경로"],
];
const PRESETS = [7, 30, 90];
const NARROW_REPORT = "(width < 40rem)";
const BAR_MIN_WIDTH = 32;

function subscribeToNarrowReport(onChange: () => void) {
  const query = window.matchMedia(NARROW_REPORT);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const narrowReport = () => window.matchMedia(NARROW_REPORT).matches;
const wideOnServer = () => false;

/** 오늘(브라우저 기준)에서 days-1 일 전까지. 서버는 조직 시간대로 다시 계산한다. */
function lastDays(days: number) {
  const today = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const from = new Date(today);
  from.setDate(today.getDate() - (days - 1));
  return { from: iso(from), to: iso(today) };
}

/** 분을 읽기 쉬운 길이로. 값이 없으면 "—". */
export function duration(minutes: number | null) {
  if (minutes === null) return "—";
  if (minutes < 1) return "1분 미만";
  if (minutes < 60) return `${minutes}분`;
  if (minutes < 60 * 24) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h}시간 ${m}분` : `${h}시간`;
  }
  const d = Math.floor(minutes / 1440);
  const h = Math.round((minutes % 1440) / 60);
  return h ? `${d}일 ${h}시간` : `${d}일`;
}
const percent = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 1000) / 10}%`);
const codeName = (groupBy: string, key: string | null) =>
  key === null ? null : ((groupBy === "type" ? TYPE_NAMES : groupBy === "priority" ? PRIORITY_NAMES : groupBy === "channel" ? CHANNEL_NAMES : {})[key] ?? key);
const EMPTY_NAME: Record<string, string> = { team: "팀 미지정", assignee: "담당자 없음", customer: "고객사 없음" };

/** SCR-49 서비스 리포트(F-27). 거르기를 바꾸면 숫자·추이·표가 함께 바뀐다. */
export function Reports() {
  const { options, staff } = useTicketOptions();
  const [filters, setFilters] = useState(() => ({ ...lastDays(30), team: "", customer: "", type: "", groupBy: "team" }));
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    return params.toString();
  }, [filters]);

  useEffect(() => {
    let live = true;
    // 다시 읽는 동안 이전 숫자를 흐리게 둔다(화면이 튀지 않게).
    const timer = setTimeout(() => setLoading(true), 0);
    api<Report>("GET", `/reports/service?${query}`, { redirectOnAuth: false }).then(
      (data) => {
        if (!live) return;
        setReport(data);
        setError("");
        setLoading(false);
      },
      (failure) => {
        if (!live) return;
        setError(failureText(failure));
        setLoading(false);
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const set = (patch: Partial<typeof filters>) => setFilters((current) => ({ ...current, ...patch }));
  const preset = PRESETS.find((days) => {
    const range = lastDays(days);
    return range.from === filters.from && range.to === filters.to;
  });

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="빠른 기간 선택">
          {PRESETS.map((days) => (
            <Button key={days} size="md" kind={preset === days ? "primary" : "tertiary"} aria-pressed={preset === days} onClick={() => set(lastDays(days))}>
              {days}일
            </Button>
          ))}
        </div>
        <div className="w-40">
          <TextInput id="report-from" type="date" labelText="시작일" size="md" value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
        </div>
        <div className="w-40">
          <TextInput id="report-to" type="date" labelText="종료일" size="md" value={filters.to} min={filters.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
        </div>
        <div className="w-40">
          <Select id="report-team" labelText="팀" size="md" value={filters.team} onChange={(e) => set({ team: e.target.value })}>
            <SelectItem value="" text="전체" />
            <SelectItem value="none" text="팀 미지정" />
            {staff.teams.map((t) => (
              <SelectItem key={t.id} value={t.id} text={t.name} />
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select id="report-customer" labelText="고객사" size="md" value={filters.customer} onChange={(e) => set({ customer: e.target.value })}>
            <SelectItem value="" text="전체" />
            <SelectItem value="none" text="고객사 없음" />
            {(options?.customers ?? []).map((c) => (
              <SelectItem key={c.id} value={c.id} text={c.name} />
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select id="report-type" labelText="유형" size="md" value={filters.type} onChange={(e) => set({ type: e.target.value })}>
            <SelectItem value="" text="전체" />
            {Object.entries(TYPE_NAMES).map(([code, name]) => (
              <SelectItem key={code} value={code} text={name} />
            ))}
          </Select>
        </div>
        <Button className="ml-auto" size="md" kind="ghost" renderIcon={Download} href={`/api/v1/reports/service/export?${query}`}>
          CSV 내려받기
        </Button>
      </div>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      {!report ? (
        error ? null : <SkeletonText paragraph lineCount={8} />
      ) : (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={loading}>
          <Body report={report} groupBy={filters.groupBy} onGroupBy={(groupBy) => set({ groupBy })} />
        </div>
      )}
    </div>
  );
}

function Stat({ title, value, notes }: { title: string; value: string; notes: string[] }) {
  return (
    <Tile className="min-w-44 flex-1">
      <p className="text-sm text-(--cds-text-secondary)">{title}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
      {notes.map((note) => (
        <p key={note} className="mt-1 text-xs text-(--cds-text-helper)">
          {note}
        </p>
      ))}
    </Tile>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border border-(--cds-border-subtle-00) p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Body({ report: r, groupBy, onGroupBy }: { report: Report; groupBy: string; onGroupBy: (value: string) => void }) {
  const period = `${r.period.from} ~ ${r.period.to} · ${r.period.days}일`;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-(--cds-text-secondary)">
        {period} · 시간대 {r.timezone}. 시간 값은 달력 시간이고, 업무시간 기준은 SLA 준수율로 봅니다.
      </p>
      <div className="flex flex-wrap gap-4">
        <Stat title="접수" value={`${r.totals.created}건`} notes={["기간 안에 만들어진 티켓"]} />
        <Stat title="해결" value={`${r.totals.resolved}건`} notes={[`답변 대기 평균 ${duration(r.resolution.averageWaitingMinutes)}`]} />
        <Stat
          title="첫 응답 중앙값"
          value={duration(r.firstResponse.medianMinutes)}
          notes={[`평균 ${duration(r.firstResponse.averageMinutes)} · 90% ${duration(r.firstResponse.p90Minutes)}`, `${r.firstResponse.count}건 기준`]}
        />
        <Stat
          title="해결 중앙값"
          value={duration(r.resolution.medianMinutes)}
          notes={[`평균 ${duration(r.resolution.averageMinutes)} · 90% ${duration(r.resolution.p90Minutes)}`, `${r.resolution.count}건 기준`]}
        />
        <Stat
          title="SLA 준수율"
          value={`${percent(r.sla.response.rate)} / ${percent(r.sla.resolution.rate)}`}
          notes={[`첫 응답 ${r.sla.response.met}/${r.sla.response.decided}건`, `해결 ${r.sla.resolution.met}/${r.sla.resolution.decided}건`]}
        />
        <Stat
          title="재오픈율"
          value={percent(r.totals.reopenRate)}
          notes={[`해결 ${r.totals.resolved}건 중 ${r.totals.reopened}건`, r.devLeadTime.count ? `개발 연계 ${r.devLeadTime.count}건 · 중앙값 ${duration(r.devLeadTime.medianMinutes)}` : "개발 연계 해결 없음"]}
        />
      </div>
      <Trend trend={r.trend} />
      <Section
        title="묶어 보기"
        action={
          <div className="w-40">
            <Select id="report-group" labelText="기준" hideLabel size="sm" value={groupBy} onChange={(e) => onGroupBy(e.target.value)}>
              {GROUPS.map(([value, text]) => (
                <SelectItem key={value} value={value} text={`${text}별`} />
              ))}
            </Select>
          </div>
        }
      >
        {r.groups.length ? (
          <ScrollableRegion label="묶어 보기 가로 스크롤">
            <Table size="sm" aria-label="묶어 보기">
              <TableHead>
                <TableRow>
                  <TableHeader>{GROUPS.find(([value]) => value === r.groupBy)?.[1]}</TableHeader>
                  <TableHeader>접수</TableHeader>
                  <TableHeader>해결</TableHeader>
                  <TableHeader>첫 응답 중앙값</TableHeader>
                  <TableHeader>해결 중앙값</TableHeader>
                  <TableHeader>SLA 준수율</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {r.groups.map((g) => (
                  <TableRow key={g.key ?? "none"}>
                    <TableCell>{g.name ?? codeName(r.groupBy, g.key) ?? EMPTY_NAME[r.groupBy] ?? "없음"}</TableCell>
                    <TableCell className="tabular-nums">{g.created}</TableCell>
                    <TableCell className="tabular-nums">{g.resolved}</TableCell>
                    <TableCell className="tabular-nums">{duration(g.firstResponseMedianMinutes)}</TableCell>
                    <TableCell className="tabular-nums">{duration(g.resolutionMedianMinutes)}</TableCell>
                    <TableCell className="tabular-nums">
                      {percent(g.slaRate)}
                      {g.slaDecided ? <span className="ml-1 text-xs text-(--cds-text-helper)">({g.slaMet}/{g.slaDecided})</span> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollableRegion>
        ) : (
          <p className="text-sm text-(--cds-text-secondary)">이 기간에 센 티켓이 없습니다.</p>
        )}
      </Section>
    </div>
  );
}

/** 접수·해결 추이. 막대 두 개를 나란히 두고, 막대마다 값을 보여 주는 도움말과 표 보기를 함께 둔다. */
function Trend({ trend }: { trend: Report["trend"] }) {
  const narrow = useSyncExternalStore(subscribeToNarrowReport, narrowReport, wideOnServer);
  const [tablePreference, setTablePreference] = useState<boolean | null>(null);
  const asTable = tablePreference ?? narrow;
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...trend.items.flatMap((i) => [i.created, i.resolved]));
  const label = (start: string) => {
    const date = new Date(`${start}T00:00:00`);
    const text = date.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
    return trend.bucket === "week" ? `${text} 주` : text;
  };
  // 막대가 많으면 아래 날짜는 몇 개 건너뛰어 겹치지 않게 한다.
  const every = Math.max(1, Math.ceil(trend.items.length / 12));
  const shown = active === null ? null : trend.items[active];

  return (
    <Section
      title={trend.bucket === "day" ? "일별 접수·해결" : "주별 접수·해결"}
      action={<Toggle id="trend-table" size="sm" labelText="표로 보기" hideLabel labelA="표로 보기" labelB="표로 보기" toggled={asTable} onToggle={setTablePreference} />}
    >
      <ul className="mb-3 flex gap-4 text-sm" aria-label="범례">
        <li className="flex items-center gap-2">
          <span className="inline-block h-3 w-3 rounded-sm bg-app-chart-info" aria-hidden /> 접수
        </li>
        <li className="flex items-center gap-2">
          <span className="inline-block h-3 w-3 rounded-sm bg-app-chart-success" aria-hidden /> 해결
        </li>
      </ul>
      {asTable ? (
        <Table size="sm" aria-label="접수·해결 추이">
          <TableHead>
            <TableRow>
              <TableHeader>{trend.bucket === "day" ? "날짜" : "주 시작일"}</TableHeader>
              <TableHeader>접수</TableHeader>
              <TableHeader>해결</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {trend.items.map((item) => (
              <TableRow key={item.start}>
                <TableCell>{item.start}</TableCell>
                <TableCell className="tabular-nums">{item.created}</TableCell>
                <TableCell className="tabular-nums">{item.resolved}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div>
          <ScrollableRegion label="접수·해결 차트 가로 스크롤">
            <div style={{ minWidth: trend.items.length * BAR_MIN_WIDTH }}>
              <div className="flex h-44 items-end border-b border-(--cds-border-strong-01)" onPointerLeave={() => setActive(null)}>
                {trend.items.map((item, index) => (
                  <button
                    key={item.start}
                    type="button"
                    className={`flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] px-[1px] outline-offset-0 ${active === index ? "bg-app-surface-muted" : ""}`}
                    aria-label={`${label(item.start)} 접수 ${item.created}건, 해결 ${item.resolved}건`}
                    onClick={() => setActive(index)}
                    onPointerEnter={() => setActive(index)}
                    onFocus={() => setActive(index)}
                    onBlur={() => setActive(null)}
                  >
                    <span className="w-1/2 max-w-3 rounded-t bg-app-chart-info" style={{ height: `${(item.created / max) * 100}%` }} />
                    <span className="w-1/2 max-w-3 rounded-t bg-app-chart-success" style={{ height: `${(item.resolved / max) * 100}%` }} />
                  </button>
                ))}
              </div>
              <div className="mt-1 flex text-[11px] text-(--cds-text-helper)" aria-hidden>
                {trend.items.map((item, index) => (
                  <span key={item.start} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">
                    {index % every === 0 ? label(item.start) : ""}
                  </span>
                ))}
              </div>
            </div>
          </ScrollableRegion>
          <p className="mt-2 min-h-5 text-sm" aria-live="polite">
            {shown ? (
              <>
                <span className="text-(--cds-text-secondary)">{label(shown.start)}</span> · 접수 <strong className="tabular-nums">{shown.created}</strong> · 해결{" "}
                <strong className="tabular-nums">{shown.resolved}</strong>
              </>
            ) : (
              <span className="text-(--cds-text-helper)">막대를 누르거나 Tab 키로 초점을 옮기면 값이 보입니다. 가장 큰 값 {max}건.</span>
            )}
          </p>
        </div>
      )}
    </Section>
  );
}
