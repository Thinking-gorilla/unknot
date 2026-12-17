"use client";

import { Button, InlineNotification, Modal, RadioButton, RadioButtonGroup, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import {
  AGE_NAMES, api, ApiFailure, BULK_ERROR_NAMES, BULK_RESULT_NAMES, CHANNEL_NAMES, CONFLICT_TEXT, failureText, isConflict, PRIORITY_NAMES, STATUS_NAMES, TYPE_NAMES,
} from "@/lib/api";
import type { StaffOptions } from "@/lib/options";

type Filters = Record<string, string | string[] | boolean | null | undefined>;
export type TicketView = {
  id: string;
  name: string;
  scope: "personal" | "team";
  team: { id: string; name: string } | null;
  owner: { name: string };
  filters: Filters;
  version: number;
  canEdit: boolean;
  updatedAt: string;
};
type Session = { user: { role: string }; scope: { teamIds: string[] } };
type Note = { kind: "success" | "error" | "warning"; text: string };

/** 저장 보기 조건(코드·상태 정의서 17.4). 목록 주소의 이름과 같다. 접수일·해결일은 저장하지 않는다. */
const ARRAY_KEYS = ["status", "channel", "type", "priority"];
const BOOL_KEYS = ["open", "reopenRequested"];
const TEXT_KEYS = ["team", "assignee", "customer", "project", "cycle", "age", "sla", "transfer", "drafts", "query", "sort"];
const UNSAVED_KEYS = ["createdOn", "resolvedOn"];
const KEY_NAMES: Record<string, string> = {
  status: "상태", channel: "접수 경로", type: "유형", priority: "우선순위", team: "팀", assignee: "담당자", customer: "고객사", project: "프로젝트", cycle: "주기", age: "경과",
  sla: "SLA", transfer: "이관", drafts: "초안", query: "검색", sort: "정렬", open: "미처리", reopenRequested: "재오픈 요청",
};

const VALUE_NAMES: Record<string, Record<string, string>> = {
  status: STATUS_NAMES,
  channel: CHANNEL_NAMES,
  type: TYPE_NAMES,
  priority: PRIORITY_NAMES,
  age: AGE_NAMES,
  sla: { warning: "임박", breached: "초과" },
  transfer: { attention: "확인 필요" },
  drafts: { pending: "승인 대기" },
  assignee: { me: "나", none: "미배정" },
  team: { none: "팀 미지정" },
  customer: { none: "고객사 없음" },
  sort: { oldest: "접수 오래된 순" },
};
/** 저장할 조건 한 줄. 사람·팀처럼 ID인 값은 '지정함'으로만 보인다. */
function describe(key: string, value: string) {
  if (BOOL_KEYS.includes(key)) return KEY_NAMES[key] ?? key;
  const table = VALUE_NAMES[key];
  const text = value
    .split(",")
    .map((code) => table?.[code] ?? (["team", "assignee", "customer", "project", "cycle"].includes(key) ? "지정함" : code))
    .join(", ");
  return `${KEY_NAMES[key] ?? key}: ${text}`;
}

/** 목록 주소의 조건 → 보기 조건 객체. */
function toFilters(filterString: string): Filters {
  const params = new URLSearchParams(filterString);
  const out: Filters = {};
  for (const key of ARRAY_KEYS) {
    const value = params.get(key);
    if (value) out[key] = value.split(",").filter(Boolean);
  }
  for (const key of BOOL_KEYS) if (params.get(key) === "true") out[key] = true;
  for (const key of TEXT_KEYS) {
    const value = params.get(key);
    if (value) out[key] = value;
  }
  return out;
}

/** 보기 조건 객체 → 목록 주소의 조건. */
export function toParams(filters: Filters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (Array.isArray(value)) {
      if (value.length) out[key] = value.join(",");
    } else if (typeof value === "boolean") {
      if (value) out[key] = "true";
    } else if (value) out[key] = value;
  }
  return out;
}

const canonical = (params: Record<string, string>) =>
  Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");

/** SCR-11 저장 보기(API 명세 21.3). 고르면 조건을 목록 주소에 적용한다. */
export function SavedViews({ filterString, teams, onApply }: { filterString: string; teams: StaffOptions["teams"]; onApply(params: Record<string, string>): void }) {
  const [views, setViews] = useState<TicketView[] | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [editor, setEditor] = useState<{ view: TicketView | null } | null>(null);
  const [deleting, setDeleting] = useState<TicketView | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      api<TicketView[] | { items: TicketView[] }>("GET", "/ticket-views").then(
        (list) => setViews(Array.isArray(list) ? list : list.items),
        (failure) => setNote({ kind: "error", text: `저장 보기를 불러오지 못했습니다. ${failureText(failure)}` }),
      ),
    [],
  );
  useEffect(() => {
    void reload();
    api<Session>("GET", "/auth/session").then(setSession, () => undefined);
  }, [reload]);

  const current = canonical(toParams(toFilters(filterString)));
  const active = views?.find((view) => canonical(toParams(view.filters)) === current && current !== "") ?? null;
  const unsaved = UNSAVED_KEYS.filter((key) => new URLSearchParams(filterString).get(key));
  const myTeams = session?.user.role === "admin" ? teams : teams.filter((team) => session?.scope.teamIds.includes(team.id));

  async function overwrite(view: TicketView) {
    setBusy(true);
    setNote(null);
    try {
      await api("PATCH", `/ticket-views/${view.id}`, { body: { expectedVersion: view.version, filters: toFilters(filterString) } });
      setNote({ kind: "success", text: `‘${view.name}’ 보기를 지금 조건으로 바꿨습니다.` });
    } catch (failure) {
      setNote({ kind: isConflict(failure) ? "warning" : "error", text: isConflict(failure) ? CONFLICT_TEXT : failureText(failure) });
    } finally {
      setBusy(false);
      void reload();
    }
  }

  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-(--cds-text-secondary)">저장 보기</span>
        {views === null ? <span className="text-sm text-(--cds-text-secondary)">불러오는 중…</span> : null}
        {views?.length === 0 ? <span className="text-sm text-(--cds-text-secondary)">아직 없습니다.</span> : null}
        {views?.map((view) => (
          <Button
            key={view.id}
            kind={active?.id === view.id ? "primary" : "tertiary"}
            size="sm"
            aria-pressed={active?.id === view.id}
            title={view.scope === "team" ? `팀 보기 · ${view.team?.name ?? ""} · 만든 사람 ${view.owner.name}` : "개인 보기"}
            onClick={() => onApply(toParams(view.filters))}
          >
            {view.name}
            <span className="ml-1 text-xs opacity-80">· {view.scope === "team" ? (view.team?.name ?? "팀") : "개인"}</span>
          </Button>
        ))}
        <Button kind="ghost" size="sm" onClick={() => setEditor({ view: null })}>
          현재 보기 저장
        </Button>
      </div>
      {active?.canEdit ? (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-sm">
          <span className="text-(--cds-text-secondary)">‘{active.name}’ 보기 적용 중</span>
          <Button kind="ghost" size="sm" disabled={busy} onClick={() => setEditor({ view: active })}>
            이름 바꾸기
          </Button>
          <Button kind="ghost" size="sm" disabled={busy} onClick={() => setDeleting(active)}>
            삭제
          </Button>
        </div>
      ) : active ? (
        <p className="mt-1 text-sm text-(--cds-text-secondary)">‘{active.name}’ 보기 적용 중 · {active.team?.name} 팀 보기입니다.</p>
      ) : null}
      {!active && views?.some((v) => v.canEdit) ? (
        <EditableOverwrite views={views.filter((v) => v.canEdit)} busy={busy} onOverwrite={(view) => void overwrite(view)} />
      ) : null}
      {note ? <InlineNotification className="mt-2" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
      {editor ? (
        <ViewEditor
          view={editor.view}
          filters={toFilters(filterString)}
          unsaved={unsaved}
          teams={myTeams}
          onClose={() => setEditor(null)}
          onSaved={(text) => {
            setEditor(null);
            setNote({ kind: "success", text });
            void reload();
          }}
          onConflict={() => {
            setEditor(null);
            setNote({ kind: "warning", text: CONFLICT_TEXT });
            void reload();
          }}
        />
      ) : null}
      {deleting ? (
        <Modal
          open
          danger
          size="xs"
          modalHeading={`‘${deleting.name}’ 보기를 지울까요?`}
          primaryButtonText={busy ? "지우는 중…" : "삭제"}
          secondaryButtonText="취소"
          primaryButtonDisabled={busy}
          onRequestClose={() => setDeleting(null)}
          onRequestSubmit={async () => {
            setBusy(true);
            try {
              await api("DELETE", `/ticket-views/${deleting.id}`);
              setNote({ kind: "success", text: "보기를 지웠습니다." });
            } catch (failure) {
              setNote({ kind: "error", text: failureText(failure) });
            } finally {
              setBusy(false);
              setDeleting(null);
              void reload();
            }
          }}
        >
          <p className="text-sm">{deleting.scope === "team" ? `${deleting.team?.name} 팀 구성원 모두의 목록에서 사라집니다.` : "내 목록에서 사라집니다."} 티켓은 바뀌지 않습니다.</p>
        </Modal>
      ) : null}
    </div>
  );
}

/** 지금 조건이 어느 보기와도 다를 때, 고칠 수 있는 보기 하나를 지금 조건으로 덮어쓴다. */
function EditableOverwrite({ views, busy, onOverwrite }: { views: TicketView[]; busy: boolean; onOverwrite(view: TicketView): void }) {
  const [target, setTarget] = useState("");
  const view = views.find((v) => v.id === target);
  return (
    <div className="mt-1 flex flex-wrap items-end gap-2">
      <div className="w-56">
        <Select id="overwrite-view" labelText="지금 조건으로 보기 바꾸기" hideLabel size="sm" value={target} onChange={(e) => setTarget(e.target.value)}>
          <SelectItem value="" text="지금 조건으로 바꿀 보기…" />
          {views.map((v) => (
            <SelectItem key={v.id} value={v.id} text={`${v.name} · ${v.scope === "team" ? (v.team?.name ?? "팀") : "개인"}`} />
          ))}
        </Select>
      </div>
      <Button kind="ghost" size="sm" disabled={!view || busy} onClick={() => view && onOverwrite(view)}>
        덮어쓰기
      </Button>
    </div>
  );
}

function ViewEditor({
  view,
  filters,
  unsaved,
  teams,
  onClose,
  onSaved,
  onConflict,
}: {
  view: TicketView | null;
  filters: Filters;
  unsaved: string[];
  teams: StaffOptions["teams"];
  onClose(): void;
  onSaved(text: string): void;
  onConflict(): void;
}) {
  const [name, setName] = useState(view?.name ?? "");
  const [scope, setScope] = useState<"personal" | "team">("personal");
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [nameError, setNameError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const empty = Object.keys(filters).length === 0;

  return (
    <Modal
      open
      size="sm"
      modalHeading={view ? "보기 이름 바꾸기" : "현재 보기 저장"}
      primaryButtonText={busy ? "저장하는 중…" : "저장"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !name.trim() || (!view && scope === "team" && !teamId)}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setNameError("");
        setError("");
        try {
          if (view) {
            await api("PATCH", `/ticket-views/${view.id}`, { body: { expectedVersion: view.version, name: name.trim() } });
            onSaved("보기 이름을 바꿨습니다.");
          } else {
            await api("POST", "/ticket-views", { body: { name: name.trim(), filters, ...(scope === "team" ? { teamId } : {}) } });
            onSaved(scope === "team" ? "팀 보기를 저장했습니다. 팀 구성원 모두 이 보기를 씁니다." : "보기를 저장했습니다.");
          }
        } catch (failure) {
          if (isConflict(failure)) return onConflict();
          if (failure instanceof ApiFailure && failure.fieldCode("name") === "DUPLICATE") setNameError("같은 이름의 보기가 있습니다.");
          else if (failure instanceof ApiFailure && failure.status === 403) setError("이 팀에는 팀 보기를 만들 수 없습니다. 내가 속한 팀을 고르세요.");
          else setError(failureText(failure));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <TextInput id="view-name" labelText="보기 이름" maxLength={60} value={name} invalid={!!nameError} invalidText={nameError} onChange={(e) => setName(e.target.value)} />
        {view ? null : (
          <>
            <RadioButtonGroup legendText="누가 쓰나요" name="view-scope" valueSelected={scope} onChange={(value) => setScope(value === "team" ? "team" : "personal")}>
              <RadioButton id="view-personal" labelText="나만 (개인 보기)" value="personal" />
              <RadioButton id="view-team" labelText="팀 함께 (팀 보기)" value="team" disabled={teams.length === 0} />
            </RadioButtonGroup>
            {scope === "team" ? (
              <Select id="view-team-id" labelText="팀" helperText="팀 구성원과 관리자가 보고 고칠 수 있습니다." value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                {teams.map((team) => (
                  <SelectItem key={team.id} value={team.id} text={team.name} />
                ))}
              </Select>
            ) : null}
            {teams.length === 0 ? <p className="text-xs text-(--cds-text-secondary)">속한 팀이 없어 팀 보기는 만들 수 없습니다.</p> : null}
            <div className="text-sm">
              <p className="cds--label">저장할 조건</p>
              {empty ? (
                <p className="text-(--cds-text-secondary)">조건 없음 (전체 티켓)</p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {Object.entries(toParams(filters)).map(([key, value]) => (
                    <Tag key={key} size="sm" type="gray">
                      {describe(key, value)}
                    </Tag>
                  ))}
                </div>
              )}
              {unsaved.length ? <p className="mt-2 text-xs text-app-warning">접수일·해결일 조건은 날마다 달라 저장하지 않습니다.</p> : null}
              <p className="mt-2 text-xs text-(--cds-text-secondary)">보기를 열 때마다 그 사람의 권한으로 목록을 다시 계산합니다.</p>
            </div>
          </>
        )}
      </Stack>
    </Modal>
  );
}

// ── 일괄 팀 배정 ────────────────────────────────────────────────

export type BulkTicket = { id: string; number: string; title: string; version: number; team: { id: string; name: string } | null };
type BulkResult = { ticketId: string; status: "assigned" | "unchanged" | "failed"; version?: number; error?: { code: string } };
type BulkResponse = { results: BulkResult[]; summary: { assigned: number; unchanged: number; failed: number } };
const RESULT_TAGS: Record<string, "green" | "gray" | "red"> = { assigned: "green", unchanged: "gray", failed: "red" };

/** 일괄 팀 배정(API 명세 21.4, 코드·상태 정의서 17.5). 건별 결과를 보여 주고, 닫으면 목록을 새로 읽는다. */
export function BulkTeamModal({ tickets, teams, onClose }: { tickets: BulkTicket[]; teams: StaffOptions["teams"]; onClose(changed: boolean): void }) {
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<BulkResponse | null>(null);
  const teamName = teams.find((t) => t.id === teamId)?.name ?? "";
  const byId = new Map(tickets.map((t) => [t.id, t]));

  if (result)
    return (
      <Modal open size="md" modalHeading="일괄 팀 배정 결과" primaryButtonText="닫고 목록 새로 고침" onRequestClose={() => onClose(true)} onRequestSubmit={() => onClose(true)}>
        <p className="mb-3 text-sm" role="status">
          {teamName} 팀으로 배정 {result.summary.assigned}건 · 이미 그 팀 {result.summary.unchanged}건 · 실패 {result.summary.failed}건
        </p>
        {result.summary.failed ? <p className="mb-3 text-xs text-(--cds-text-secondary)">실패한 티켓은 목록을 새로 고친 뒤 다시 골라 배정하세요.</p> : null}
        <div className="max-h-96 overflow-y-auto">
          <Table size="sm" aria-label="일괄 배정 결과">
            <TableHead>
              <TableRow>
                <TableHeader>번호</TableHeader>
                <TableHeader>제목</TableHeader>
                <TableHeader>결과</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {result.results.map((row) => {
                const ticket = byId.get(row.ticketId);
                return (
                  <TableRow key={row.ticketId}>
                    <TableCell className="whitespace-nowrap font-mono">{ticket?.number ?? "—"}</TableCell>
                    <TableCell>{ticket?.title ?? row.ticketId}</TableCell>
                    <TableCell>
                      <Tag size="sm" type={RESULT_TAGS[row.status]}>
                        {BULK_RESULT_NAMES[row.status] ?? row.status}
                      </Tag>
                      {row.error ? <span className="block text-xs text-app-danger">{BULK_ERROR_NAMES[row.error.code] ?? row.error.code}</span> : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </Modal>
    );

  return (
    <Modal
      open
      size="sm"
      modalHeading={`${tickets.length}건 팀 배정`}
      primaryButtonText={busy ? "배정하는 중…" : "배정"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !teamId || tickets.length === 0}
      onRequestClose={() => onClose(false)}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          setResult(
            await api<BulkResponse>("POST", "/tickets/bulk-team-assignment", {
              body: { teamId, items: tickets.map((t) => ({ ticketId: t.id, expectedVersion: t.version })) },
            }),
          );
        } catch (failure) {
          setError(failure instanceof ApiFailure && failure.fieldCode("teamId") ? "비활성이거나 없는 팀입니다. 다른 팀을 고르세요." : failureText(failure));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        {teams.length === 0 ? (
          <InlineNotification kind="info" lowContrast hideCloseButton title="고를 수 있는 활성 팀이 없습니다." />
        ) : (
          <Select id="bulk-team" labelText="배정할 팀" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            {teams.map((team) => (
              <SelectItem key={team.id} value={team.id} text={team.name} />
            ))}
          </Select>
        )}
        <p className="text-sm text-(--cds-text-secondary)">건마다 따로 처리합니다. 다른 사람이 먼저 바꾼 티켓이나 종료된 티켓은 건너뛰고 나머지를 배정합니다.</p>
        <ul className="max-h-40 overflow-y-auto text-sm">
          {tickets.map((t) => (
            <li key={t.id} className="truncate">
              <span className="font-mono">{t.number}</span> {t.title}
              {t.team ? <span className="text-xs text-(--cds-text-secondary)"> · 지금 {t.team.name}</span> : null}
            </li>
          ))}
        </ul>
      </Stack>
    </Modal>
  );
}
