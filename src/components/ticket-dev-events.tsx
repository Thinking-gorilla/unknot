"use client";

import { InlineNotification, SkeletonText, Tag } from "@carbon/react";
import { useEffect, useState, type ReactNode } from "react";
import {
  api, CHECK_CONCLUSION_NAMES, CHECK_CONCLUSION_TAGS, CHECK_STATUS_NAMES, dateTime, DEPLOYMENT_KIND_NAMES, DEPLOYMENT_RESULT_NAMES, DEPLOYMENT_RESULT_TAGS, failureText,
  PROJECT_ITEM_STATUS_NAMES, PROJECT_ITEM_STATUS_TAGS, shortSha,
} from "@/lib/api";

// 응답 모양(API 명세 19.2)
type Events = {
  projectItems: { githubProjectId: string; status: string; registeredAt: string | null; error: string | null }[];
  checks: { prNumber: number; name: string; status: string; conclusion: string | null; url: string | null; eventAt: string }[];
  records: {
    id: string;
    kind: string;
    environment: string | null;
    isProduction: boolean;
    result: string;
    version: string | null;
    commitSha: string | null;
    url: string | null;
    occurredAt: string;
    rolledBackAt: string | null;
  }[];
};

const Ext = ({ href, children }: { href: string | null; children: ReactNode }) =>
  href ? (
    <a className="cds--link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

function Block({ title, empty, children }: { title: string; empty: string | null; children: ReactNode }) {
  return (
    <div className="border border-(--cds-border-subtle-00) p-4">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {empty ? <p className="text-sm text-(--cds-text-secondary)">{empty}</p> : children}
    </div>
  );
}

/**
 * SCR-12 담당자 티켓 상세의 "개발 이벤트"(F-24, API 명세 19.2). GitHub Project 등록, 연결 PR의 CI 검사,
 * 이 티켓 PR이 포함된 릴리스·배포·승인·롤백 기록을 보여 준다. 직원만 본다(고객은 403).
 */
export function DevelopmentEvents({ ticketId, version }: { ticketId: string; version: number }) {
  const [events, setEvents] = useState<Events | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<Events>("GET", `/tickets/${ticketId}/development-events`).then(
      (next) => {
        if (!live) return;
        setEvents(next);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [ticketId, version]);

  return (
    <section className="mt-10">
      <h2 className="mb-1 text-lg font-semibold">개발 이벤트</h2>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">GitHub에서 받은 기록입니다. unknot은 배포를 실행하거나 승인하지 않습니다.</p>
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title="개발 이벤트를 읽지 못했습니다." subtitle={error} /> : null}
      {!events ? (
        error ? null : <SkeletonText paragraph lineCount={4} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Block title="GitHub Project 등록" empty={events.projectItems.length ? null : "등록한 Project가 없습니다. 프로젝트에 GitHub Project를 지정하면 이관한 이슈를 등록합니다."}>
              <ul className="text-sm">
                {events.projectItems.map((item) => (
                  <li key={item.githubProjectId} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                    <span className="break-all font-mono text-xs">{item.githubProjectId}</span>
                    <Tag size="sm" type={PROJECT_ITEM_STATUS_TAGS[item.status] ?? "gray"}>
                      {PROJECT_ITEM_STATUS_NAMES[item.status] ?? item.status}
                    </Tag>
                    {item.registeredAt ? <span className="text-xs text-(--cds-text-secondary)">{dateTime(item.registeredAt)}</span> : null}
                    {item.error ? <span className="w-full text-xs text-app-danger-emphasis">{item.error}</span> : null}
                  </li>
                ))}
              </ul>
            </Block>
            <Block title="PR 검사(CI)" empty={events.checks.length ? null : "연결 PR의 검사 결과가 아직 없습니다."}>
              <ul className="text-sm">
                {events.checks.map((check) => (
                  <li key={`${check.prNumber}-${check.name}`} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                    <span className="font-mono text-xs text-(--cds-text-secondary)">PR #{check.prNumber}</span>
                    <Ext href={check.url}>{check.name}</Ext>
                    {check.status === "completed" && check.conclusion ? (
                      <Tag size="sm" type={CHECK_CONCLUSION_TAGS[check.conclusion] ?? "gray"}>
                        {CHECK_CONCLUSION_NAMES[check.conclusion] ?? check.conclusion}
                      </Tag>
                    ) : (
                      <Tag size="sm" type="blue">
                        {CHECK_STATUS_NAMES[check.status] ?? check.status}
                      </Tag>
                    )}
                    <span className="text-xs text-(--cds-text-secondary)">{dateTime(check.eventAt)}</span>
                  </li>
                ))}
              </ul>
            </Block>
          </div>
          <Block title="릴리스·배포 기록" empty={events.records.length ? null : "이 티켓의 PR이 포함된 릴리스나 배포 기록이 아직 없습니다."}>
            <ul className="text-sm">
              {events.records.map((record) => (
                <li key={record.id} className="flex flex-wrap items-center gap-2 border-b border-(--cds-border-subtle-00) py-1.5">
                  <span className="w-12 font-semibold">{DEPLOYMENT_KIND_NAMES[record.kind] ?? record.kind}</span>
                  <Tag size="sm" type={DEPLOYMENT_RESULT_TAGS[record.result] ?? "gray"}>
                    {DEPLOYMENT_RESULT_NAMES[record.result] ?? record.result}
                  </Tag>
                  {record.environment ? <span className="font-mono text-xs">{record.environment}</span> : null}
                  {record.isProduction ? (
                    <Tag size="sm" type="blue">
                      운영
                    </Tag>
                  ) : record.environment ? (
                    <Tag size="sm" type="cool-gray">
                      테스트
                    </Tag>
                  ) : null}
                  <Ext href={record.url}>{record.version ?? shortSha(record.commitSha)}</Ext>
                  {record.version && record.commitSha ? <span className="font-mono text-xs text-(--cds-text-secondary)">{shortSha(record.commitSha)}</span> : null}
                  <span className="text-xs text-(--cds-text-secondary)">{dateTime(record.occurredAt)}</span>
                  {record.rolledBackAt ? (
                    <Tag size="sm" type="red">
                      {`롤백됨 ${dateTime(record.rolledBackAt)}`}
                    </Tag>
                  ) : null}
                </li>
              ))}
            </ul>
          </Block>
        </div>
      )}
    </section>
  );
}
