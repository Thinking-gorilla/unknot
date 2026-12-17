"use client";

import { Tag } from "@carbon/react";
import { useEffect, useState } from "react";
import { Panel } from "@/components/ticket-detail";
import { api, dateTime, failureText, minutesText, OLA_STATE_NAMES, OLA_STATE_TAGS, SPAN_END_NAMES } from "@/lib/api";

type Span = {
  team: { id: string; name: string };
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  targetMinutes: number | null;
  dueAt: string | null;
  state: string;
};

/** 팀별 OLA 구간(API 명세 22.4, 코드·상태 정의서 18.4). 고객 SLA와 따로 계산한다. */
export function OlaPanel({ ticketId, version }: { ticketId: string; version: number }) {
  const [spans, setSpans] = useState<Span[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<{ spans: Span[] }>("GET", `/tickets/${ticketId}/ola`).then(
      (data) => live && setSpans(data.spans),
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [ticketId, version]);

  return (
    <Panel title="팀 처리 목표(OLA)">
      <p className="mb-2 text-xs text-(--cds-text-secondary)">팀이 티켓을 맡은 구간마다 내부 목표를 잽니다. 고객 SLA와 따로 셉니다.</p>
      {error ? <p className="text-sm text-app-danger">{error}</p> : null}
      {spans === null ? (
        error ? null : <p className="text-sm text-(--cds-text-secondary)">불러오는 중…</p>
      ) : spans.length === 0 ? (
        <p className="text-sm text-(--cds-text-secondary)">아직 팀이 맡은 구간이 없습니다.</p>
      ) : (
        <ol className="text-sm">
          {spans.map((span, index) => (
            <li key={`${span.team.id}-${span.startedAt}-${index}`} className="border-b border-(--cds-border-subtle-00) py-2 last:border-b-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{span.team.name}</span>
                <Tag size="sm" type={OLA_STATE_TAGS[span.state] ?? "gray"}>
                  {OLA_STATE_NAMES[span.state] ?? span.state}
                </Tag>
              </div>
              <dl className="mt-1 grid grid-cols-[4rem_1fr] gap-x-2 text-xs text-(--cds-text-secondary)">
                <dt>시작</dt>
                <dd>{dateTime(span.startedAt)}</dd>
                <dt>끝</dt>
                <dd>{span.endedAt ? `${dateTime(span.endedAt)}${span.endReason ? ` · ${SPAN_END_NAMES[span.endReason] ?? span.endReason}` : ""}` : "진행 중"}</dd>
                <dt>목표</dt>
                <dd>{span.targetMinutes ? `${minutesText(span.targetMinutes)} · 기한 ${dateTime(span.dueAt)}` : "정책 없음"}</dd>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
