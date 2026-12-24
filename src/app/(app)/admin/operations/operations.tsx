"use client";

import { Button, InlineNotification, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, Tile } from "@carbon/react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiFailure, dateTime, failureText, HOLD_REASON_NAMES, MAIL_KIND_NAMES, TRANSFER_ERROR_NAMES, TRANSFER_STATUS_NAMES, TRANSFER_STATUS_TAGS } from "@/lib/api";
import { usePolling } from "@/lib/use-visible";

// ── 응답 모양(서버 operationsOverview, API 명세 16.2) ─────────────

type Overview = {
  worker: { lastSeenAt: string | null; healthy: boolean };
  channels?: { failed24h: number; disabled: { id: string; name: string; autoDisabledAt: string; lastError: string | null }[] };
  mail: { failed: number; items: { id: string; kind: string; toEmail: string; attempts: number; lastError: string | null; createdAt: string }[] };
  transfers: {
    attention: number;
    items: { ticket: { id: string; number: string; title: string }; transferId: string; status: string; errorKind: string | null; errorMessage: string | null; updatedAt: string }[];
  };
  webhooks: { failed: number; items: { deliveryId: string; event: string; action: string | null; attempts: number; error: string | null; receivedAt: string }[] };
  triage: { failed24h: number };
  inboundMail?: {
    held: number;
    items: { id: string; mailbox: { address: string }; from: { email: string; name: string | null }; subject: string | null; holdReason: string | null; ticket: { id: string; number: string } | null; receivedAt: string }[];
  };
  permissions: { items: { kind: "repository_unusable" | "installation_suspended"; project: { id: string; name: string } | null; repository: string | null; reason: string }[] };
};

const PERMISSION_NAMES: Record<string, string> = { repository_unusable: "저장소를 쓸 수 없음", installation_suspended: "GitHub 설치 중지" };
const REFRESH_MS = 60_000;

function Summary({ title, value, ok, note }: { title: string; value: ReactNode; ok: boolean; note?: string }) {
  return (
    <Tile className="min-w-40 flex-1">
      <p className="text-sm text-(--cds-text-secondary)">{title}</p>
      <p className={`mt-2 text-2xl font-semibold tabular-nums ${ok ? "text-app-success" : "text-app-danger"}`}>{value}</p>
      {note ? <p className="mt-1 text-xs text-(--cds-text-helper)">{note}</p> : null}
    </Tile>
  );
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-lg font-semibold">
        {title} <span className="font-normal text-(--cds-text-secondary)">{count}건</span>
      </h2>
      {count === 0 ? <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">{empty}</p> : children}
      {count > 20 ? <p className="mt-1 text-xs text-(--cds-text-helper)">최근 20건만 보여 줍니다.</p> : null}
    </section>
  );
}

/** 운영 점검(코드·상태 정의서 12.3). 1분마다 새로 읽는다. 실패한 메일은 여기서 다시 보낸다. */
export function Operations() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState<{ kind: "success" | "error" | "warning"; text: string } | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [at, setAt] = useState("");

  const load = useCallback(
    () =>
      api<Overview>("GET", "/admin/operations").then(
        (next) => {
          setData(next);
          setError("");
          setAt(new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        },
        (failure) => setError(failureText(failure)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // 가려진 탭에서는 쉬고, 다시 보이면 바로 읽는다.
  usePolling(() => void load(), REFRESH_MS);

  async function retryMail(id: string) {
    setRetrying(id);
    setNote(null);
    try {
      await api("POST", `/admin/mail-deliveries/${id}/retry`);
      setNote({ kind: "success", text: "메일을 다시 보내도록 넣었습니다." });
    } catch (failure) {
      // 409: 이미 다른 사람이 다시 보냈거나 실패 상태가 아니다.
      setNote(failure instanceof ApiFailure && failure.status === 409 ? { kind: "warning", text: "이미 실패 상태가 아닌 메일입니다. 목록을 새로 읽었습니다." } : { kind: "error", text: failureText(failure) });
    } finally {
      setRetrying(null);
      await load();
    }
  }

  if (!data) return error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : <SkeletonText paragraph lineCount={8} />;
  const { worker, mail, transfers, webhooks, triage, permissions } = data;
  const inbound = data.inboundMail ?? { held: 0, items: [] };
  const channels = data.channels ?? { failed24h: 0, disabled: [] };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" kind="tertiary" onClick={() => void load()}>
          새로 읽기
        </Button>
        <p className="text-sm text-(--cds-text-secondary)" aria-live="polite">
          {at ? `${at} 기준 · 1분마다 갱신` : null}
        </p>
      </div>
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} subtitle="마지막으로 받은 내용을 보여 주고 있습니다." role="alert" /> : null}
      {note ? <InlineNotification kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}

      <div className="flex flex-wrap gap-4">
        <Summary title="워커" value={worker.healthy ? "정상" : "응답 없음"} ok={worker.healthy} note={worker.lastSeenAt ? `마지막 신호 ${dateTime(worker.lastSeenAt)}` : "신호를 받은 적이 없습니다"} />
        <Summary title="메일 실패" value={mail.failed} ok={mail.failed === 0} />
        <Summary title="이관 확인 필요" value={transfers.attention} ok={transfers.attention === 0} note="실패·확인 필요 이관" />
        <Summary title="수신 메일 보류" value={inbound.held} ok={inbound.held === 0} note="검토해 다시 처리할 메일" />
        <Summary title="웹훅 실패" value={webhooks.failed} ok={webhooks.failed === 0} />
        <Summary title="AI 추천 실패" value={triage.failed24h} ok={triage.failed24h === 0} note="최근 24시간" />
        <Summary title="알림 채널 실패" value={channels.failed24h} ok={channels.failed24h === 0 && channels.disabled.length === 0} note={channels.disabled.length ? `자동으로 꺼진 채널 ${channels.disabled.length}개` : "최근 24시간"} />
      </div>
      {!worker.healthy ? (
        <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title="워커가 30초 넘게 응답하지 않습니다."
          subtitle="메일 발송, GitHub 이관, 웹훅 처리, AI 추천이 멈춰 있습니다. 워커 프로세스를 확인해 주세요."
        />
      ) : null}

      <Section title="GitHub 이관 확인 필요" count={transfers.attention} empty="확인이 필요한 이관이 없습니다.">
        <Table size="md" aria-label="GitHub 이관 확인 필요">
          <TableHead>
            <TableRow>
              <TableHeader>티켓</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>오류</TableHeader>
              <TableHeader>최근 변경</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {transfers.items.map((row) => (
              <TableRow key={row.transferId}>
                <TableCell>
                  <Link className="cds--link" href={`/ops/tickets/${row.ticket.id}`}>
                    <span className="font-mono">{row.ticket.number}</span> {row.ticket.title}
                  </Link>
                </TableCell>
                <TableCell>
                  <Tag size="sm" type={TRANSFER_STATUS_TAGS[row.status] ?? "gray"}>
                    {TRANSFER_STATUS_NAMES[row.status] ?? row.status}
                  </Tag>
                </TableCell>
                <TableCell className="break-words">
                  {row.errorKind ? (TRANSFER_ERROR_NAMES[row.errorKind] ?? row.errorKind) : "—"}
                  {row.errorMessage ? <span className="block text-xs text-(--cds-text-secondary)">{row.errorMessage}</span> : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <Section title="GitHub 권한 문제" count={permissions.items.length} empty="권한 문제가 없습니다.">
        <Table size="md" aria-label="GitHub 권한 문제">
          <TableHead>
            <TableRow>
              <TableHeader>종류</TableHeader>
              <TableHeader>프로젝트</TableHeader>
              <TableHeader>저장소</TableHeader>
              <TableHeader>원인</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {permissions.items.map((row, index) => (
              <TableRow key={`${row.kind}-${row.project?.id ?? index}`}>
                <TableCell>{PERMISSION_NAMES[row.kind] ?? row.kind}</TableCell>
                <TableCell>
                  {row.project ? (
                    <Link className="cds--link" href={`/ops/projects/${row.project.id}`}>
                      {row.project.name}
                    </Link>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="font-mono">{row.repository ?? "—"}</TableCell>
                <TableCell className="break-words">{row.reason}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-(--cds-text-secondary)">
          저장소 허용과 설치 연결은{" "}
          <Link className="cds--link" href="/admin/settings?tab=services">
            운영 설정의 외부 서비스 탭
          </Link>
          에서 고칩니다.
        </p>
      </Section>

      <Section title="수신 메일 보류" count={inbound.held} empty="보류된 수신 메일이 없습니다.">
        <Table size="md" aria-label="수신 메일 보류">
          <TableHead>
            <TableRow>
              <TableHeader>보낸 사람</TableHeader>
              <TableHeader>제목</TableHeader>
              <TableHeader>보류 사유</TableHeader>
              <TableHeader>받은 시각</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {inbound.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="break-all">
                  {row.from.name ? `${row.from.name} ` : ""}
                  <span className="text-(--cds-text-secondary)">&lt;{row.from.email}&gt;</span>
                  <span className="block text-xs text-(--cds-text-helper)">→ {row.mailbox.address}</span>
                </TableCell>
                <TableCell className="break-words">
                  <Link className="cds--link" href={`/admin/email-deliveries?status=held&open=${row.id}`}>
                    {row.subject || "(제목 없음)"}
                  </Link>
                </TableCell>
                <TableCell>{row.holdReason ? (HOLD_REASON_NAMES[row.holdReason] ?? row.holdReason) : "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.receivedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-(--cds-text-secondary)">
          <Link className="cds--link" href="/admin/email-deliveries?status=held">
            수신 기록
          </Link>
          에서 내용을 확인하고 다시 대조, 티켓에 붙이기, 새로 접수, 무시 중 하나로 처리합니다.
        </p>
      </Section>

      <Section title="메일 발송 실패" count={mail.failed} empty="실패한 메일이 없습니다.">
        <Table size="md" aria-label="메일 발송 실패">
          <TableHead>
            <TableRow>
              <TableHeader>종류</TableHeader>
              <TableHeader>받는 사람</TableHeader>
              <TableHeader>시도</TableHeader>
              <TableHeader>오류</TableHeader>
              <TableHeader>만든 시각</TableHeader>
              <TableHeader />
            </TableRow>
          </TableHead>
          <TableBody>
            {mail.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{MAIL_KIND_NAMES[row.kind] ?? row.kind}</TableCell>
                <TableCell className="break-all">{row.toEmail}</TableCell>
                <TableCell>{row.attempts}</TableCell>
                <TableCell className="break-words">{row.lastError ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.createdAt)}</TableCell>
                <TableCell>
                  <Button size="sm" kind="ghost" disabled={retrying !== null} onClick={() => void retryMail(row.id)}>
                    다시 보내기
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <Section title="자동으로 꺼진 알림 채널" count={channels.disabled.length} empty="자동으로 꺼진 알림 채널이 없습니다.">
        <Table size="md" aria-label="자동으로 꺼진 알림 채널">
          <TableHead>
            <TableRow>
              <TableHeader>채널</TableHeader>
              <TableHeader>꺼진 시각</TableHeader>
              <TableHeader>마지막 오류</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {channels.disabled.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{row.name}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.autoDisabledAt)}</TableCell>
                <TableCell className="break-words">{row.lastError ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-(--cds-text-secondary)">
          보내기가 10번 이어서 실패해 껐습니다. 받는 주소를 확인하고{" "}
          <Link className="cds--link" href="/admin/settings?tab=channels">
            운영 설정 › 알림 채널
          </Link>
          에서 시험 발송으로 확인한 뒤 다시 켜 주세요.
        </p>
      </Section>

      <Section title="웹훅 처리 실패" count={webhooks.failed} empty="처리에 실패한 웹훅이 없습니다.">
        <Table size="md" aria-label="웹훅 처리 실패">
          <TableHead>
            <TableRow>
              <TableHeader>이벤트</TableHeader>
              <TableHeader>전달 ID</TableHeader>
              <TableHeader>시도</TableHeader>
              <TableHeader>오류</TableHeader>
              <TableHeader>받은 시각</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {webhooks.items.map((row) => (
              <TableRow key={row.deliveryId}>
                <TableCell className="font-mono">
                  {row.event}
                  {row.action ? `.${row.action}` : ""}
                </TableCell>
                <TableCell className="break-all font-mono text-xs">{row.deliveryId}</TableCell>
                <TableCell>{row.attempts}</TableCell>
                <TableCell className="break-words">{row.error ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.receivedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-(--cds-text-secondary)">여러 번 다시 시도한 뒤에도 처리하지 못한 전달입니다. 연결된 이슈·PR 상태가 티켓과 어긋날 수 있으니 오류를 확인해 주세요.</p>
      </Section>
    </div>
  );
}
