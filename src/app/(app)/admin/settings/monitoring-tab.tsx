"use client";

import {
  Button, CodeSnippet, InlineNotification, Select, SelectItem, SkeletonText, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput, Toggle,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  ALERT_STATUS_NAMES, api, ApiFailure, CONFLICT_TEXT, dateTime, failureText, isConflict, MONITORING_OUTCOME_NAMES, MONITORING_OUTCOME_TAGS, MONITORING_RESULT_NAMES,
  MONITORING_RESULT_TAGS, SEVERITY_NAMES, SEVERITY_TAGS,
} from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { Empty, Toolbar, useAction, type Guard, type Named } from "./settings-kit";

// ── SCR-47 모니터링 소스 (API 명세 20.2) ───────────────────────

type Source = {
  id: string;
  name: string;
  services: string[];
  customer: Named | null;
  project: Named | null;
  isActive: boolean;
  version: number;
  webhookUrl: string;
  lastReceivedAt: string | null;
  lastResult: string | null;
  counts: { events: number; openTickets: number };
  createdAt: string;
  updatedAt: string;
};
type Event = {
  id: string;
  eventId: string;
  status: string;
  alertKey: string;
  service: string;
  environment: string;
  severity: string | null;
  title: string;
  occurredAt: string;
  receivedAt: string;
  outcome: string;
  ticket: { id: string; number: string } | null;
};
type Form = { name: string; services: string; customerId: string; projectId: string; isActive: boolean };
type Secret = { name: string; webhookUrl: string; secret: string; rotated: boolean };

/** 줄바꿈·쉼표로 나눈 서비스 이름(앞뒤 공백 제거, 빈 값 제외). */
const servicesOf = (text: string) => text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
function servicesProblem(text: string) {
  const list = servicesOf(text);
  if (!list.length) return "서비스를 하나 이상 적어 주세요.";
  if (list.length > 20) return "서비스는 20개까지 적을 수 있습니다.";
  if (list.some((s) => s.length > 100)) return "서비스 이름은 100자까지입니다.";
  if (new Set(list).size !== list.length) return "같은 서비스가 두 번 있습니다.";
  return "";
}

/** 소스를 만들거나 바꾼 결과의 오류를 칸별로 나눈다. */
function formErrors(failure: unknown) {
  if (!(failure instanceof ApiFailure)) return null;
  const name = failure.fieldCode("name");
  const services = failure.fieldCode("services");
  if (!name && !services && !failure.fieldCode("customerId") && !failure.fieldCode("projectId")) return null;
  return {
    name: name === "DUPLICATE" ? "같은 이름의 소스가 있습니다." : name ? "이름을 확인해 주세요." : "",
    services: services ? "서비스 목록을 확인해 주세요. 1~20개, 겹치지 않아야 합니다." : "",
    other: failure.fieldCode("customerId") || failure.fieldCode("projectId") ? "고를 수 없는 고객사나 프로젝트입니다." : "",
  };
}

export function MonitoringTab({ customers, guarded }: { customers: Named[]; guarded: Guard }) {
  const { staff } = useTicketOptions();
  const [items, setItems] = useState<Source[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const { run, banner } = useAction();
  const [create, setCreate] = useState<Form | null>(null);
  const [edit, setEdit] = useState<{ source: Source; form: Form } | null>(null);
  const [rotate, setRotate] = useState<Source | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [errors, setErrors] = useState<{ name: string; services: string; other: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<Source | null>(null);

  const reload = useCallback(
    () =>
      api<Source[] | { items: Source[] }>("GET", "/admin/monitoring-sources").then(
        (list) => {
          setItems(Array.isArray(list) ? list : list.items);
          setLoadError("");
        },
        (failure) => setLoadError(failureText(failure)),
      ),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const withCurrent = (list: Named[], current: Named | null) => (current && !list.some((c) => c.id === current.id) ? [...list, { ...current, name: `${current.name} (비활성)` }] : list);
  const fields = (prefix: string, form: Form, set: (form: Form) => void, current: Source | null) => {
    const problem = form.services ? servicesProblem(form.services) : "";
    return (
      <>
        <TextInput
          id={`${prefix}-name`}
          labelText="이름"
          placeholder="운영 API 가동 감시"
          maxLength={100}
          invalid={!!errors?.name}
          invalidText={errors?.name}
          value={form.name}
          onChange={(e) => set({ ...form, name: e.target.value })}
        />
        <TextArea
          id={`${prefix}-services`}
          labelText="받을 서비스"
          helperText="경보의 service 값이 이 목록에 있어야 받습니다. 한 줄에 하나씩, 또는 쉼표로 나눠 적습니다(최대 20개)."
          rows={3}
          invalid={!!problem || !!errors?.services}
          invalidText={problem || errors?.services}
          value={form.services}
          onChange={(e) => set({ ...form, services: e.target.value })}
        />
        {servicesOf(form.services).length ? (
          <div className="flex flex-wrap gap-1">
            {servicesOf(form.services).map((s, i) => (
              <Tag key={`${s}-${i}`} size="sm" type="cool-gray">
                {s}
              </Tag>
            ))}
          </div>
        ) : null}
        <Select id={`${prefix}-customer`} labelText="고객사" helperText="장애 티켓을 이 고객사로 접수합니다." value={form.customerId} onChange={(e) => set({ ...form, customerId: e.target.value })}>
          <SelectItem value="" text="고객사 없음" />
          {withCurrent(customers, current?.customer ?? null).map((c) => (
            <SelectItem key={c.id} value={c.id} text={c.name} />
          ))}
        </Select>
        <Select id={`${prefix}-project`} labelText="프로젝트" helperText="장애 티켓을 이 프로젝트에 연결합니다." value={form.projectId} onChange={(e) => set({ ...form, projectId: e.target.value })}>
          <SelectItem value="" text="프로젝트 없음" />
          {withCurrent(staff.projects, current?.project ?? null).map((p) => (
            <SelectItem key={p.id} value={p.id} text={p.name} />
          ))}
        </Select>
        {errors?.other ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.other} /> : null}
      </>
    );
  };
  const formOk = (form: Form) => !!form.name.trim() && !servicesProblem(form.services);

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        모니터링 도구가 보내는 경보를 장애 티켓으로 받습니다. 같은 경보가 반복되면 열린 장애 티켓 하나에 묶고, 해소 이벤트는 기록만 남깁니다(티켓을 자동으로 해결하지 않습니다). 등록한 소스의 등록한 서비스 경보만 받습니다.
      </p>
      <dl className="mb-6 grid max-w-3xl gap-x-6 gap-y-2 bg-app-surface-muted p-4 text-sm md:grid-cols-[8rem_1fr]">
        <dt className="text-(--cds-text-secondary)">수신 주소</dt>
        <dd className="font-mono text-xs">POST /api/v1/webhooks/monitoring/{"{소스 ID}"}</dd>
        <dt className="text-(--cds-text-secondary)">서명</dt>
        <dd>
          헤더 <code className="font-mono text-xs">x-unknot-signature: sha256=HMAC_SHA256(인증 값, 본문 원문)</code>의 16진수. 인증 값은 발급·교체할 때 한 번만 보여 줍니다.
        </dd>
        <dt className="text-(--cds-text-secondary)">중복</dt>
        <dd>같은 소스의 같은 eventId는 처음 결과를 그대로 돌려줍니다.</dd>
      </dl>

      {secret ? (
        <div className="mb-6 max-w-3xl">
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title={secret.rotated ? `${secret.name}의 인증 값을 바꿨습니다.` : `${secret.name} 소스를 등록했습니다.`}
            subtitle={`인증 값은 지금 한 번만 보여 줍니다. 모니터링 도구의 웹훅 설정에 바로 넣으세요.${secret.rotated ? " 이전 값으로 서명한 경보는 지금부터 401로 거절합니다." : ""}`}
          />
          <p className="mb-1 mt-3 text-xs text-(--cds-text-secondary)">인증 값</p>
          <CodeSnippet type="single" feedback="복사했습니다" aria-label="인증 값 복사">
            {secret.secret}
          </CodeSnippet>
          <p className="mb-1 mt-3 text-xs text-(--cds-text-secondary)">웹훅 주소</p>
          <CodeSnippet type="single" feedback="복사했습니다" aria-label="웹훅 주소 복사">
            {secret.webhookUrl}
          </CodeSnippet>
          <p className="mb-1 mt-3 text-xs text-(--cds-text-secondary)">서명 헤더</p>
          <CodeSnippet type="single" feedback="복사했습니다" aria-label="서명 방식 복사">
            {"x-unknot-signature: sha256=<HMAC_SHA256(인증 값, 본문 원문)의 16진수>"}
          </CodeSnippet>
          <Button className="mt-3" kind="tertiary" size="sm" onClick={() => setSecret(null)}>
            보관했습니다
          </Button>
        </div>
      ) : null}

      <Toolbar>
        <Button
          size="md"
          onClick={() => {
            setErrors(null);
            setCreate({ name: "", services: "", customerId: "", projectId: "", isActive: true });
          }}
        >
          소스 등록
        </Button>
      </Toolbar>
      {loadError ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={loadError} /> : null}
      {!items ? (
        loadError ? null : <SkeletonText paragraph lineCount={3} />
      ) : items.length === 0 ? (
        <Empty text="등록한 모니터링 소스가 없습니다. 소스를 등록하면 경보를 장애 티켓으로 받습니다." />
      ) : (
        <Table size="md" aria-label="모니터링 소스">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>서비스</TableHeader>
              <TableHeader>고객사 · 프로젝트</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>최근 수신</TableHeader>
              <TableHeader>열린 장애</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((source) => (
              <TableRow key={source.id} className={opened?.id === source.id ? "bg-app-info-selected" : undefined}>
                <TableCell>
                  <button type="button" className="cds--link text-left font-semibold" onClick={() => setOpened(opened?.id === source.id ? null : source)}>
                    {source.name}
                  </button>
                  <span className="block text-xs text-(--cds-text-helper)">수신 {source.counts.events}건</span>
                </TableCell>
                <TableCell>
                  <div className="flex max-w-56 flex-wrap gap-1">
                    {source.services.map((s) => (
                      <Tag key={s} size="sm" type="cool-gray">
                        {s}
                      </Tag>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="text-sm">
                  {source.customer?.name ?? <span className="text-(--cds-text-helper)">고객사 없음</span>}
                  <span className="block text-xs text-(--cds-text-secondary)">{source.project?.name ?? "프로젝트 없음"}</span>
                </TableCell>
                <TableCell>
                  <Tag size="sm" type={source.isActive ? "green" : "gray"}>
                    {source.isActive ? "수신 중" : "꺼짐"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  {source.lastReceivedAt ? dateTime(source.lastReceivedAt) : <span className="text-(--cds-text-helper)">받은 적 없음</span>}
                  {source.lastResult ? (
                    <span className="block">
                      <Tag size="sm" type={MONITORING_RESULT_TAGS[source.lastResult] ?? "gray"}>
                        {MONITORING_RESULT_NAMES[source.lastResult] ?? source.lastResult}
                      </Tag>
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>{source.counts.openTickets ? <span className="font-semibold text-app-danger">{source.counts.openTickets}건</span> : "0건"}</TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setErrors(null);
                      setEdit({
                        source,
                        form: { name: source.name, services: source.services.join("\n"), customerId: source.customer?.id ?? "", projectId: source.project?.id ?? "", isActive: source.isActive },
                      });
                    }}
                  >
                    설정
                  </Button>
                  <Button kind="ghost" size="sm" onClick={() => setRotate(source)}>
                    인증 값 교체
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {opened ? <SourceEvents key={opened.id} source={opened} onClose={() => setOpened(null)} /> : null}

      <Modal
        open={!!create}
        modalHeading="모니터링 소스 등록"
        primaryButtonText={busy ? "등록하는 중…" : "등록"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !create || !formOk(create)}
        onRequestClose={() => setCreate(null)}
        onRequestSubmit={async () => {
          if (!create) return;
          setBusy(true);
          setErrors(null);
          try {
            const body = { name: create.name.trim(), services: servicesOf(create.services), customerId: create.customerId || null, projectId: create.projectId || null };
            const made = await guarded(() => api<Source & { secret: string }>("POST", "/admin/monitoring-sources", { body }));
            setSecret({ name: made.name, webhookUrl: made.webhookUrl, secret: made.secret, rotated: false });
            setCreate(null);
            void reload();
          } catch (failure) {
            if (failure instanceof ApiFailure && failure.code === "REAUTH_CANCELLED") return;
            setErrors(formErrors(failure) ?? { name: "", services: "", other: failureText(failure) });
          } finally {
            setBusy(false);
          }
        }}
      >
        {create ? (
          <Stack gap={5}>
            {fields("source-new", create, setCreate, null)}
            <p className="text-xs text-(--cds-text-secondary)">등록하면 인증 값을 한 번만 보여 줍니다. 등록 전에 비밀번호를 다시 확인합니다.</p>
          </Stack>
        ) : null}
      </Modal>

      <Modal
        open={!!edit}
        modalHeading={`${edit?.source.name ?? ""} 설정`}
        primaryButtonText={busy ? "저장하는 중…" : "저장"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !edit || !formOk(edit.form)}
        onRequestClose={() => setEdit(null)}
        onRequestSubmit={async () => {
          if (!edit) return;
          const { source, form } = edit;
          const body: Record<string, unknown> = { expectedVersion: source.version };
          if (form.name.trim() !== source.name) body.name = form.name.trim();
          const services = servicesOf(form.services);
          if (services.join("\n") !== source.services.join("\n")) body.services = services;
          if ((form.customerId || null) !== (source.customer?.id ?? null)) body.customerId = form.customerId || null;
          if ((form.projectId || null) !== (source.project?.id ?? null)) body.projectId = form.projectId || null;
          if (form.isActive !== source.isActive) body.isActive = form.isActive;
          setBusy(true);
          setErrors(null);
          try {
            await api("PATCH", `/admin/monitoring-sources/${source.id}`, { body });
            setEdit(null);
            await run(async () => undefined, "소스 설정을 저장했습니다.");
          } catch (failure) {
            if (isConflict(failure)) {
              setEdit(null);
              await run(async () => {
                throw new ApiFailure(409, "VERSION_CONFLICT", CONFLICT_TEXT);
              });
            } else setErrors(formErrors(failure) ?? { name: "", services: "", other: failureText(failure) });
          } finally {
            setBusy(false);
            void reload();
          }
        }}
      >
        {edit ? (
          <Stack gap={5}>
            {fields("source-edit", edit.form, (form) => setEdit({ ...edit, form }), edit.source)}
            <Toggle
              id="source-edit-active"
              labelText="경보 받기"
              labelA="꺼짐 (웹훅이 404)"
              labelB="수신 중"
              toggled={edit.form.isActive}
              onToggle={(checked) => setEdit({ ...edit, form: { ...edit.form, isActive: checked } })}
            />
          </Stack>
        ) : null}
      </Modal>

      <Modal
        open={!!rotate}
        danger
        modalHeading="인증 값 교체"
        primaryButtonText={busy ? "바꾸는 중…" : "교체"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy}
        onRequestClose={() => setRotate(null)}
        onRequestSubmit={async () => {
          if (!rotate) return;
          setBusy(true);
          const ok = await run(async () => {
            const reply = await guarded(() => api<{ secret: string }>("POST", `/admin/monitoring-sources/${rotate.id}/rotate-secret`));
            setSecret({ name: rotate.name, webhookUrl: rotate.webhookUrl, secret: reply.secret, rotated: true });
          });
          setBusy(false);
          if (ok) setRotate(null);
        }}
      >
        <p className="text-sm">
          {rotate?.name}의 인증 값을 새로 만듭니다. 이전 값은 바로 무효가 되어, 모니터링 도구 설정을 바꾸기 전까지 들어오는 경보는 서명 오류(401)로 거절됩니다. 바꾸기 전에 비밀번호를 다시 확인합니다.
        </p>
      </Modal>
    </>
  );
}

/** 소스 하나의 최근 수신 이벤트(최근 수신순). */
function SourceEvents({ source, onClose }: { source: Source; onClose(): void }) {
  const [page, setPage] = useState<{ items: Event[]; nextCursor: string | null } | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  useEffect(() => {
    api<{ items: Event[]; nextCursor: string | null }>("GET", `/admin/monitoring-sources/${source.id}/events?limit=30`).then(setPage, (failure) => setError(failureText(failure)));
  }, [source.id]);
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<{ items: Event[]; nextCursor: string | null }>("GET", `/admin/monitoring-sources/${source.id}/events?limit=30&cursor=${encodeURIComponent(page.nextCursor)}`);
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  };
  return (
    <section className="mt-8">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{source.name} · 최근 수신 이벤트</h3>
        <Button kind="ghost" size="sm" onClick={onClose}>
          닫기
        </Button>
      </div>
      <p className="mb-3 text-sm text-(--cds-text-secondary)">저장한 이벤트만 보입니다. 서명 오류나 형식 오류로 거절한 요청은 소스의 최근 수신 결과에만 남습니다.</p>
      {error ? <InlineNotification className="mb-3" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={3} />
      ) : page.items.length === 0 ? (
        <Empty text="아직 받은 이벤트가 없습니다." />
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table size="sm" aria-label={`${source.name} 수신 이벤트`}>
              <TableHead>
                <TableRow>
                  <TableHeader>수신</TableHeader>
                  <TableHeader>eventId</TableHeader>
                  <TableHeader>상태</TableHeader>
                  <TableHeader>경보 키</TableHeader>
                  <TableHeader>서비스 · 환경</TableHeader>
                  <TableHeader>심각도</TableHeader>
                  <TableHeader>결과</TableHeader>
                  <TableHeader>티켓</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {page.items.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell className="whitespace-nowrap">
                      {dateTime(event.receivedAt)}
                      <span className="block text-xs text-(--cds-text-helper)">발생 {dateTime(event.occurredAt)}</span>
                    </TableCell>
                    <TableCell className="break-all font-mono text-xs">{event.eventId}</TableCell>
                    <TableCell>
                      <Tag size="sm" type={event.status === "firing" ? "red" : "green"}>
                        {ALERT_STATUS_NAMES[event.status] ?? event.status}
                      </Tag>
                    </TableCell>
                    <TableCell className="break-all">
                      <span className="font-mono text-xs">{event.alertKey}</span>
                      <span className="block text-xs text-(--cds-text-secondary)">{event.title}</span>
                    </TableCell>
                    <TableCell>
                      {event.service} · <span className="font-mono text-xs">{event.environment}</span>
                    </TableCell>
                    <TableCell>
                      {event.severity ? (
                        <Tag size="sm" type={SEVERITY_TAGS[event.severity] ?? "gray"}>
                          {SEVERITY_NAMES[event.severity] ?? event.severity}
                        </Tag>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Tag size="sm" type={MONITORING_OUTCOME_TAGS[event.outcome] ?? "gray"}>
                        {MONITORING_OUTCOME_NAMES[event.outcome] ?? event.outcome}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      {event.ticket ? (
                        <Link className="cds--link font-mono" href={`/ops/tickets/${event.ticket.id}`}>
                          {event.ticket.number}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {page.nextCursor ? (
            <Button className="mt-3" size="md" kind="ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? "불러오는 중…" : "더 보기"}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
