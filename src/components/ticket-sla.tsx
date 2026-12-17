"use client";

import { InlineLoading, Tag } from "@carbon/react";
import { useEffect, useState } from "react";
import { Panel } from "@/components/ticket-detail";
import { api, dateTimeIn, DEADLINE_KIND_NAMES, failureText, businessMinutesText, SLA_STATE_NAMES, SLA_STATE_TAGS } from "@/lib/api";

type Deadline = {
  kind: string;
  targetMinutes: number;
  dueAt: string;
  warnAt: string;
  metAt: string | null;
  pausedAt: string | null;
  state: string;
  remainingMinutes: number | null;
  pausedMinutes: number;
};
type SlaView = { policy: { id: string; name: string; version: number } | null; timezone: string | null; deadlines: Deadline[] };

/**
 * 고객 SLA 기한(API 명세 18.2). 담당자 화면에만 둔다.
 * 남은 시간과 멈춘 시간은 업무시간(캘린더의 영업 구간) 기준이다.
 * 티켓이 바뀔 때(버전) 다시 읽는다.
 */
export function SlaPanel({ ticketId, version }: { ticketId: string; version: number }) {
  const [view, setView] = useState<SlaView | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<SlaView>("GET", `/tickets/${ticketId}/sla`).then(
      (next) => {
        if (!live) return;
        setView(next);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [ticketId, version]);

  return (
    <Panel title="SLA">
      {error ? <p className="text-sm text-app-danger">{error}</p> : null}
      {!view && !error ? <InlineLoading description="읽는 중" /> : null}
      {view && !view.policy ? <p className="text-sm text-(--cds-text-secondary)">이 티켓에는 SLA 기한이 없습니다. 접수 때 맞는 고객 SLA 정책이 없었습니다.</p> : null}
      {view?.policy ? (
        <>
          <p className="mb-2 text-xs text-(--cds-text-secondary)">
            {view.policy.name} · 정책 버전 {view.policy.version}
            {view.timezone ? ` · ${view.timezone} 기준` : ""}
          </p>
          <ul className="flex flex-col gap-3">
            {view.deadlines.map((d) => (
              <li key={d.kind} className={`border-l-4 bg-app-surface p-3 text-sm ${d.state === "breached" ? "border-(--cds-support-error)" : d.state === "warning" ? "border-(--cds-support-warning)" : d.state === "met" ? "border-(--cds-support-success)" : "border-app-border"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{DEADLINE_KIND_NAMES[d.kind] ?? d.kind}</span>
                  <Tag size="sm" type={SLA_STATE_TAGS[d.state] ?? "gray"}>
                    {SLA_STATE_NAMES[d.state] ?? d.state}
                  </Tag>
                  <span className="text-xs text-(--cds-text-secondary)">목표 {businessMinutesText(d.targetMinutes)}</span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
                  <div>
                    <dt className="text-xs text-(--cds-text-secondary)">기한</dt>
                    <dd>{dateTimeIn(d.dueAt, view.timezone)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--cds-text-secondary)">{d.state === "met" ? "충족" : d.state === "paused" ? "멈춘 시각" : "남은 업무시간"}</dt>
                    <dd className={d.state === "breached" ? "font-semibold text-app-danger" : undefined}>
                      {d.state === "met" ? dateTimeIn(d.metAt, view.timezone) : d.state === "breached" ? "기한 지남" : d.state === "paused" ? dateTimeIn(d.pausedAt, view.timezone) : businessMinutesText(d.remainingMinutes)}
                    </dd>
                  </div>
                  {d.state === "paused" ? (
                    <div>
                      <dt className="text-xs text-(--cds-text-secondary)">멈추기 전 남은 시간</dt>
                      <dd>{businessMinutesText(d.remainingMinutes)}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="text-xs text-(--cds-text-secondary)">멈춘 시간 합계</dt>
                    <dd>{d.pausedMinutes ? businessMinutesText(d.pausedMinutes) : "없음"}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-(--cds-text-secondary)">남은 시간은 영업시간만 셉니다. 답변 대기 중에는 정책에 따라 기한이 멈춥니다.</p>
        </>
      ) : null}
    </Panel>
  );
}
