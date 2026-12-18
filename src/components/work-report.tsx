"use client";

import { Button, InlineNotification, Select, SelectItem, SkeletonText, TextInput } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, dateTime, failureText, minutesText } from "@/lib/api";
import type { WorkReport } from "@/server/services/work-reports";

export function MonthlyWorkReport({ staff, company, projectId, compact = false }: { staff: boolean; company?: boolean; projectId?: string; compact?: boolean }) {
  const [month, setMonth] = useState("");
  const [department, setDepartment] = useState("");
  const [report, setReport] = useState<WorkReport | null>(null);
  const [error, setError] = useState("");
  const query = new URLSearchParams();
  if (month) query.set("month", month);
  if (projectId) query.set("project", projectId);
  const period = query.toString();

  useEffect(() => {
    let current = true;
    api<WorkReport>("GET", "/reports/work?" + period).then((data) => {
      if (current) { setReport(data); setError(""); }
    }, (failure) => {
      if (current) { setReport(null); setError(failureText(failure)); }
    });
    return () => { current = false; };
  }, [period]);

  const SectionHeading = compact ? "h3" : "h2";
  const ready = report && (!month || report.month === month);
  const group = ready && department ? report.groups.find((item) => (item.id ?? "none") === department) : undefined;
  const totals = group?.totals ?? (ready ? report.totals : null);
  const items = ready ? report.items.filter((item) => !group || item.departmentId === group.id) : [];
  const phaseRows = ready ? report.phases.flatMap((phase) => {
    const minutes = group ? items.reduce((sum, item) => sum + (item.phases.find((row) => row.phase === phase.phase)?.minutes ?? 0), 0) : phase.minutes;
    return minutes ? [{ ...phase, minutes }] : [];
  }) : [];
  const waiting = staff ? [
    { label: "변경 집합 기록 → QA 통과", values: items.flatMap(({ wait }) => wait?.qaMinutes != null ? [wait.qaMinutes] : []) },
    { label: "QA 통과 → 운영 반영 확인", values: items.flatMap(({ wait }) => wait?.deployMinutes != null ? [wait.deployMinutes] : []) },
  ] : [];
  if (group) query.set("department", department);
  const stats = totals ? [
    ["접수", totals.created + "건"], ["해결", totals.resolved + "건"], ["실제 투입", minutesText(totals.minutes)],
    ["해결 티켓 중 시간 기록", `${totals.recordedResolved}/${totals.resolved}건`],
    ...(totals.ratings ? [["평균 만족도", `${(totals.ratingSum / totals.ratings).toFixed(1)}점 · ${totals.ratings}건`]] : []),
  ] : [];

  return <section aria-label="월간 투입 리포트" className={compact ? "mt-6" : undefined}>
    {compact ? <h2 className="mb-3 text-lg font-semibold">월간 투입 리포트</h2> : null}
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <TextInput id={compact ? "project-work-month" : "work-month"} size="md" type="month" labelText="조회 월"
        value={month || report?.month || ""} onChange={(event) => { setMonth(event.target.value); setDepartment(""); }} />
      {staff && ready ? <Select id="work-report-department" labelText="요청 부서·고객사" size="md" value={department} onChange={(event) => setDepartment(event.target.value)}>
        <SelectItem value="" text="조회 범위 전체" />
        {report.groups.map((item) => <SelectItem key={item.id ?? "none"} value={item.id ?? "none"} text={item.name} />)}
      </Select> : null}
      {ready ? <Button kind="tertiary" size="md" href={"/api/v1/reports/work/export?" + query.toString()}>CSV 내려받기</Button> : null}
    </div>
    {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} /> : !ready ? <SkeletonText lineCount={3} paragraph /> : <>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">{company ? "우리 부서 전체" : staff ? "열람 범위" : "내가 볼 수 있는 티켓"} · {report.timezone} · 투입시간은 작업일, 해결은 상태 변경일 기준</p>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {stats.map(([label, value]) => <div key={label} className="bg-app-surface-muted p-3"><dt className="text-sm">{label}</dt><dd className="mt-1 text-lg font-semibold">{value}</dd></div>)}
      </dl>
      {waiting.length ? <section aria-label="검증·배포 대기시간" className="mt-4">
        <SectionHeading className="mb-2 text-sm font-semibold">검증·배포 대기시간</SectionHeading>
        <p className="mb-2 text-xs text-(--cds-text-secondary)">기록된 구간의 평균 경과시간입니다. 운영 반영은 이 기간에 공개 안내를 올린 건을 집계합니다.</p>
        <dl className="grid gap-2 sm:grid-cols-2">
          {waiting.map(({ label, values }) => <div key={label} className="bg-app-surface-muted p-3 text-sm">
            <dt>{label}</dt>
            <dd className="mt-1 font-medium">{values.length ? `${minutesText(Math.round(values.reduce((sum, value) => sum + value, 0) / values.length))} · ${values.length}건` : "집계할 기록 없음"}</dd>
          </div>)}
        </dl>
      </section> : null}
      {phaseRows.length ? <dl aria-label="단계별 투입시간" className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {phaseRows.map((phase) => <div className="flex gap-2" key={phase.phase ?? "none"}><dt>{phase.label}</dt><dd className="font-semibold">{minutesText(phase.minutes)}</dd></div>)}
      </dl> : null}
      {staff && !department && report.groups.length > 1 ? <ul aria-label="부서별 투입시간" className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {report.groups.map((item) => <li key={item.id ?? "none"}><button type="button" className="cds--link" onClick={() => setDepartment(item.id ?? "none")}>{item.name}</button> · {minutesText(item.totals.minutes)}</li>)}
      </ul> : null}
      {items.some((item) => item.release) ? <section aria-labelledby="monthly-releases" className="mt-5">
        <SectionHeading id="monthly-releases" className="text-sm font-semibold">공개 운영 반영 내역</SectionHeading>
        <ul className="mt-2 divide-y divide-app-border">
          {items.flatMap((item) => item.release ? [<li key={item.id} className="py-2 text-sm">
            <Link className="cds--link break-words" href={(staff ? "/ops/tickets/" : "/portal/tickets/") + item.id}>{item.number} · {item.title}</Link>
            <p className="mt-1 break-words font-medium">{item.release.versionName}{item.release.rolledBack ? " · 운영 배포 롤백" : ""}</p>
            <p className="whitespace-pre-wrap break-words">{item.release.summary}</p>
            <p className="mt-1 text-xs text-(--cds-text-secondary)">운영 확인 {dateTime(item.release.verifiedAt)} · 공개 {dateTime(item.release.publishedAt)}</p>
          </li>] : [])}
        </ul>
      </section> : null}
      {items.length ? <details className="mt-5">
        <summary className="cursor-pointer text-sm font-semibold">집계 티켓 {items.length}건</summary>
        <ul className="mt-2 divide-y divide-app-border">
          {items.map((item) => <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
            <Link className="cds--link break-words" href={(staff ? "/ops/tickets/" : "/portal/tickets/") + item.id}>{item.number} · {item.title}</Link>
            <span>{item.minutes ? minutesText(item.minutes) : "기간 내 기록 없음"}</span>
          </li>)}
        </ul>
      </details> : <p className="mt-5 text-sm">이 기간에 집계할 티켓이 없습니다.</p>}
    </>}
  </section>;
}
