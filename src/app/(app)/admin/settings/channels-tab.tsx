"use client";

import {
  Button,
  Checkbox,
  CodeSnippet,
  InlineNotification,
  OverflowMenu,
  OverflowMenuItem,
  RadioButton,
  RadioButtonGroup,
  Select,
  SelectItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
  TextInput,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText } from "@/lib/api";
import { Empty, Toolbar, useAction, useList, type Guard, type Named } from "./settings-kit";

// ── 외부 알림 채널 (F-29, API 명세 24.3) ─────────────────────────

type Channel = {
  id: string;
  name: string;
  format: "slack" | "json";
  urlHost: string;
  events: string[];
  team: Named | null;
  project: Named | null;
  isActive: boolean;
  autoDisabledAt: string | null;
  consecutiveFailures: number;
  lastSentAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  version: number;
};
type Delivery = { id: string; kind: string; ticket: { id: string; number: string } | null; status: "queued" | "sent" | "failed"; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null };
type Form = { id: string | null; version: number; name: string; format: Channel["format"]; url: string; events: string[]; teamId: string; projectId: string };

export const CHANNEL_EVENT_NAMES: Record<string, string> = {
  ticket_created: "새 요청 접수",
  sla_warning: "SLA 기한 임박",
  sla_breached: "SLA 기한 초과",
  reopen_requested: "재오픈 요청",
  approval_requested: "승인 요청",
  transfer_failed: "GitHub 이관 실패·확인 필요",
  mail_held: "수신 메일 보류",
  repository_deployment: "저장소 운영 배포·롤백",
  project_qa_ready: "개발 작업 완료 · 검증 요청",
  deployment_confirmation_missing: "운영 반영 확인 누락",
};
const FORMAT_NAMES = { slack: "Slack 호환 웹훅", json: "서명한 JSON" } as const;
const DELIVERY_STATUS: Record<string, readonly [string, "blue" | "green" | "red"]> = { queued: ["보내는 중", "blue"], sent: ["보냄", "green"], failed: ["실패", "red"] };
const FIELD_MESSAGES: Record<string, Record<string, string>> = {
  url: { NOT_ALLOWED: "https 주소만 쓸 수 있고, IP 주소나 내부망 주소는 쓸 수 없습니다.", INVALID_FORMAT: "주소 형식이 올바르지 않습니다." },
  name: { DUPLICATE: "같은 이름의 채널이 있습니다.", NOT_ALLOWED: "채널을 더 만들 수 없습니다(20개까지)." },
  events: { REQUIRED: "보낼 알림을 하나 이상 고르세요." },
};

function status(channel: Channel) {
  if (channel.autoDisabledAt) return <Tag size="sm" type="red">자동 꺼짐</Tag>;
  return channel.isActive ? <Tag size="sm" type="green">켜짐</Tag> : <Tag size="sm" type="gray">꺼짐</Tag>;
}

export function ChannelsTab({ guarded }: { guarded: Guard }) {
  const [items, setItems] = useState<Channel[] | null>(null);
  const [events, setEvents] = useState<string[]>(Object.keys(CHANNEL_EVENT_NAMES));
  const teams = useList<Named & { isActive: boolean }>("/admin/teams");
  const projects = useList<Named & { isActive: boolean }>("/admin/projects");
  const { run, banner } = useAction();
  const [form, setForm] = useState<Form | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const openForm = (next: Form) => {
    setErrors({});
    setForm(next);
    setFormOpen(true);
  };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState<{ name: string; secret: string; rotated: boolean } | null>(null);
  const [history, setHistory] = useState<{ channel: Channel; items: Delivery[] | null } | null>(null);
  const [archive, setArchive] = useState<Channel | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      api<{ items: Channel[]; events: string[] }>("GET", "/admin/notification-channels").then(
        (page) => {
          setItems(page.items);
          setEvents(page.events);
        },
        () => setItems([]),
      ),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  async function save() {
    if (!form) return;
    setBusy(true);
    setErrors({});
    const base = { name: form.name, events: form.events, teamId: form.teamId || null, projectId: form.projectId || null };
    try {
      if (form.id) {
        await guarded(() => api("PATCH", `/admin/notification-channels/${form.id}`, { body: { ...base, expectedVersion: form.version, ...(form.url.trim() ? { url: form.url.trim() } : {}) } }));
      } else {
        const made = await guarded(() => api<Channel & { secret?: string }>("POST", "/admin/notification-channels", { body: { ...base, format: form.format, url: form.url.trim() } }));
        if (made.secret) setSecret({ name: made.name, secret: made.secret, rotated: false });
      }
      setFormOpen(false);
      await run(async () => undefined, form.id ? "채널을 고쳤습니다." : "채널을 만들었습니다. 시험 발송으로 받는 쪽을 확인해 보세요.");
      await reload();
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "REAUTH_CANCELLED") return;
      if (failure instanceof ApiFailure && failure.fields.length) {
        setErrors(Object.fromEntries(failure.fields.map((f) => [f.field.split(".")[0], FIELD_MESSAGES[f.field.split(".")[0]]?.[f.code] ?? "값을 확인해 주세요."])));
      } else setErrors({ general: failure instanceof ApiFailure && failure.code === "VERSION_CONFLICT" ? "다른 사람이 먼저 고쳤습니다. 창을 닫고 다시 열어 주세요." : failureText(failure) });
    } finally {
      setBusy(false);
    }
  }

  const openHistory = (channel: Channel) => {
    setHistory({ channel, items: null });
    api<{ items: Delivery[] }>("GET", `/admin/notification-channels/${channel.id}/deliveries?limit=20`).then(
      (page) => setHistory({ channel, items: page.items }),
      () => setHistory({ channel, items: [] }),
    );
  };
  const filters = (channel: Channel) => [channel.team ? `팀: ${channel.team.name}` : null, channel.project ? `프로젝트: ${channel.project.name}` : null].filter(Boolean).join(" · ") || "전체";
  const toggleEvent = (code: string, on: boolean) => form && setForm({ ...form, events: on ? [...form.events, code] : form.events.filter((e) => e !== code) });

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        팀 채팅방 같은 외부 주소로 알림을 보냅니다. 사건 이름, 티켓 번호와 제목, 링크만 보내고 고객 연락처·본문·내부 메모는 보내지 않습니다. 채널은 조회 범위를 거치지 않으므로 받는 방의 구성원을 확인해 주세요.
      </p>
      {secret ? (
        <div className="mb-6 max-w-3xl">
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title={secret.rotated ? `${secret.name}의 서명 비밀값을 바꿨습니다.` : `${secret.name} 채널의 서명 비밀값입니다.`}
            subtitle="지금 한 번만 보여 줍니다. 받는 쪽에서 X-Unknot-Signature 를 검증할 때 씁니다."
          />
          <CodeSnippet className="mt-3" type="single" feedback="복사했습니다" aria-label="서명 비밀값 복사">
            {secret.secret}
          </CodeSnippet>
          <Button className="mt-3" kind="tertiary" size="sm" onClick={() => setSecret(null)}>
            보관했습니다
          </Button>
        </div>
      ) : null}
      <Toolbar>
        <Button
          size="md"
          onClick={() => openForm({ id: null, version: 0, name: "", format: "slack", url: "", events: ["sla_breached"], teamId: "", projectId: "" })}
        >
          채널 추가
        </Button>
      </Toolbar>
      {items && items.length === 0 ? <Empty text="알림 채널이 없습니다. 채널을 추가하면 SLA 초과 같은 사건을 팀 채팅방으로 받을 수 있습니다." /> : null}
      {items?.length ? (
        <Table size="md" aria-label="알림 채널">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>받는 곳</TableHeader>
              <TableHeader>보내는 알림</TableHeader>
              <TableHeader>거르기</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>마지막 발송</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((channel) => (
              <TableRow key={channel.id}>
                <TableCell>
                  {channel.name}
                  <span className="block text-xs text-(--cds-text-helper)">{FORMAT_NAMES[channel.format]}</span>
                </TableCell>
                <TableCell className="break-all font-mono text-xs">{channel.urlHost}</TableCell>
                <TableCell className="max-w-xs text-sm">{channel.events.map((e) => CHANNEL_EVENT_NAMES[e] ?? e).join(", ")}</TableCell>
                <TableCell className="text-sm">{filters(channel)}</TableCell>
                <TableCell>
                  {status(channel)}
                  {channel.consecutiveFailures ? <span className="block text-xs text-app-danger">연속 실패 {channel.consecutiveFailures}회</span> : null}
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  {channel.lastSentAt ? dateTime(channel.lastSentAt) : "—"}
                  {channel.lastError && channel.lastFailedAt ? <span className="block max-w-56 truncate text-xs text-app-danger" title={channel.lastError}>{channel.lastError}</span> : null}
                </TableCell>
                <TableCell className="w-12">
                  <OverflowMenu size="sm" flipped aria-label={`${channel.name} 메뉴`}>
                    <OverflowMenuItem
                      itemText="고치기"
                      onClick={() => openForm({ id: channel.id, version: channel.version, name: channel.name, format: channel.format, url: "", events: channel.events, teamId: channel.team?.id ?? "", projectId: channel.project?.id ?? "" })}
                    />
                    <OverflowMenuItem
                      itemText="시험 발송"
                      onClick={() => void run(() => api("POST", `/admin/notification-channels/${channel.id}/test`), "시험 메시지를 보냈습니다. 잠시 뒤 최근 발송 기록에서 결과를 확인하세요.")}
                    />
                    <OverflowMenuItem itemText="최근 발송 기록" onClick={() => openHistory(channel)} />
                    {channel.format === "json" ? (
                      <OverflowMenuItem
                        itemText="서명 비밀값 다시 만들기"
                        onClick={() =>
                          void run(async () => {
                            const made = await guarded(() => api<{ secret: string }>("POST", `/admin/notification-channels/${channel.id}/rotate-secret`));
                            setSecret({ name: channel.name, secret: made.secret, rotated: true });
                          })
                        }
                      />
                    ) : null}
                    <OverflowMenuItem
                      itemText={channel.isActive ? "끄기" : "켜기"}
                      onClick={() =>
                        void run(
                          () => api("PATCH", `/admin/notification-channels/${channel.id}`, { body: { expectedVersion: channel.version, isActive: !channel.isActive } }),
                          channel.isActive ? "채널을 껐습니다." : "채널을 켰습니다. 연속 실패 횟수를 0으로 돌렸습니다.",
                        ).then(() => reload())
                      }
                    />
                    <OverflowMenuItem itemText="보관" isDelete hasDivider onClick={() => setArchive(channel)} />
                  </OverflowMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={formOpen}
        size="md"
        modalHeading={form?.id ? "채널 고치기" : "채널 추가"}
        primaryButtonText={busy ? "저장하는 중…" : "저장"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !form?.name.trim() || (!form?.id && !form?.url.trim()) || !form?.events.length}
        onRequestClose={() => setFormOpen(false)}
        onRequestSubmit={() => void save()}
      >
        {form ? (
          <Stack gap={5}>
            {errors.general ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.general} /> : null}
            <TextInput id="channel-name" labelText="이름" maxLength={60} value={form.name} invalid={!!errors.name} invalidText={errors.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            {form.id ? null : (
              <RadioButtonGroup legendText="형식" name="channel-format" valueSelected={form.format} onChange={(value) => setForm({ ...form, format: value as Form["format"] })}>
                <RadioButton id="channel-format-slack" value="slack" labelText="Slack 호환 웹훅 (Slack, Mattermost 등)" />
                <RadioButton id="channel-format-json" value="json" labelText="서명한 JSON (직접 만든 수신 서버)" />
              </RadioButtonGroup>
            )}
            <TextInput
              id="channel-url"
              labelText="받는 주소"
              type="url"
              placeholder={form.id ? "바꿀 때만 넣으세요" : "https://hooks.slack.com/services/…"}
              helperText={form.id ? "저장한 주소는 다시 보여 주지 않습니다. 비워 두면 그대로 둡니다." : "https 주소만 쓸 수 있습니다. 저장하면 다시 보여 주지 않습니다."}
              value={form.url}
              invalid={!!errors.url}
              invalidText={errors.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
            />
            <fieldset>
              <legend className="cds--label">보낼 알림</legend>
              {events.map((code) => (
                <Checkbox key={code} id={`channel-event-${code}`} labelText={CHANNEL_EVENT_NAMES[code] ?? code} checked={form.events.includes(code)} onChange={(_, { checked }) => toggleEvent(code, checked)} />
              ))}
              {errors.events ? <p className="cds--form-requirement block text-app-danger">{errors.events}</p> : null}
            </fieldset>
            <div className="grid gap-4 md:grid-cols-2">
              <Select id="channel-team" labelText="팀으로 거르기 (선택)" helperText="고르면 그 팀 티켓의 알림만 보냅니다. 저장소 배포는 받지 않습니다." value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
                <SelectItem value="" text="전체" />
                {teams.items
                  .filter((t) => t.isActive || t.id === form.teamId)
                  .map((t) => (
                    <SelectItem key={t.id} value={t.id} text={t.name} />
                  ))}
              </Select>
              <Select id="channel-project" labelText="프로젝트로 거르기 (선택)" helperText="고르면 그 프로젝트의 티켓·저장소 알림만 보냅니다." value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
                <SelectItem value="" text="전체" />
                {projects.items
                  .filter((p) => p.isActive || p.id === form.projectId)
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id} text={p.name} />
                  ))}
              </Select>
            </div>
          </Stack>
        ) : null}
      </Modal>

      <Modal open={!!history} passiveModal size="lg" modalHeading={`${history?.channel.name ?? ""} 최근 발송`} onRequestClose={() => setHistory(null)}>
        {history?.items === null ? (
          <p className="text-sm">불러오는 중…</p>
        ) : history?.items.length ? (
          <Table size="sm" aria-label="최근 발송">
            <TableHead>
              <TableRow>
                <TableHeader>알림</TableHeader>
                <TableHeader>티켓</TableHeader>
                <TableHeader>결과</TableHeader>
                <TableHeader>시도</TableHeader>
                <TableHeader>시각</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {history.items.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>{d.kind === "test" ? "시험 발송" : (CHANNEL_EVENT_NAMES[d.kind] ?? d.kind)}</TableCell>
                  <TableCell>{d.ticket?.number ?? "—"}</TableCell>
                  <TableCell>
                    <Tag size="sm" type={DELIVERY_STATUS[d.status]?.[1] ?? "gray"}>
                      {DELIVERY_STATUS[d.status]?.[0] ?? d.status}
                    </Tag>
                    {d.lastError ? <span className="block text-xs text-app-danger">{d.lastError}</span> : null}
                  </TableCell>
                  <TableCell>{d.attempts}</TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(d.sentAt ?? d.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-(--cds-text-secondary)">최근 30일 동안 보낸 기록이 없습니다.</p>
        )}
      </Modal>

      <Modal
        open={!!archive}
        danger
        modalHeading="채널 보관"
        primaryButtonText="보관"
        secondaryButtonText="취소"
        onRequestClose={() => setArchive(null)}
        onRequestSubmit={async () => {
          if (!archive) return;
          const target = archive;
          setArchive(null);
          if (await run(() => api("POST", `/admin/notification-channels/${target.id}/archive`), `${target.name} 채널을 보관했습니다. 더는 알림을 보내지 않습니다.`)) void reload();
        }}
      >
        <p className="text-sm">{archive?.name} 채널로 더는 알림을 보내지 않고 목록에서 뺍니다. 되살릴 수 없으니 다시 쓰려면 새로 등록해 주세요.</p>
      </Modal>
    </>
  );
}
