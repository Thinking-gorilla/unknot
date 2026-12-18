"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import {
  Button, Checkbox, DismissibleTag, InlineNotification, Search, Select, SelectItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag,
} from "@carbon/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { BulkTeamModal, SavedViews } from "@/components/ticket-views";
import { AGE_NAMES, api, CHANNEL_NAMES, dateTime, failureText, PRIORITY_NAMES, PRIORITY_TAGS, STATUS_NAMES, STATUS_TAGS, TYPE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

type Item = {
  id: string;
  number: string;
  title: string;
  type: string;
  status: string;
  priority: string;
  customer: { id: string; name: string } | null;
  team: { id: string; name: string } | null;
  assignee: { id: string; name: string } | null;
  reopenRequested: boolean;
  pendingDrafts: number;
  updatedAt: string;
  /** 직원 목록 항목의 버전(API 명세 21.3). 일괄 배정의 expectedVersion으로 쓴다. */
  version: number;
};
type Page = { items: Item[]; nextCursor: string | null };

/** 목록 API(API 명세 13.1)와 같은 이름의 거르기. 주소창에 그대로 남겨 운영 현황의 링크로 바로 열 수 있다. */
const FILTERS = ["query", "status", "open", "channel", "type", "priority", "team", "assignee", "customer", "project", "cycle", "age", "createdOn", "resolvedOn", "drafts", "reopenRequested", "transfer", "sla", "sort"] as const;

const VIEWS: { label: string; params: Record<string, string> }[] = [
  { label: "미처리", params: { open: "true" } },
  { label: "미배정", params: { open: "true", assignee: "none" } },
  { label: "내 담당", params: { open: "true", assignee: "me" } },
  { label: "답변 대기", params: { status: "waiting_for_requester" } },
  { label: "초안 승인 대기", params: { drafts: "pending" } },
  { label: "재오픈 요청", params: { reopenRequested: "true" } },
  { label: "이관 확인 필요", params: { open: "true", transfer: "attention" } },
  { label: "SLA 임박", params: { open: "true", sla: "warning" } },
  { label: "SLA 초과", params: { open: "true", sla: "breached" } },
];

/** 주소에서 목록 거르기만 고른다(scope 같은 다른 값은 무시한다). */
function pickFilters(params: URLSearchParams) {
  const out = new URLSearchParams();
  for (const key of FILTERS) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  return out.toString();
}

function fetchPage(filterString: string, after: string | null) {
  const request = new URLSearchParams(filterString);
  request.set("scope", "all");
  request.set("limit", "50");
  if (after) request.set("cursor", after);
  return api<Page>("GET", `/tickets?${request}`);
}

const names = (value: string, table: Record<string, string>) =>
  value
    .split(",")
    .map((code) => table[code] ?? code)
    .join(", ");

/** SCR-11 담당자 티켓 목록. */
/** 한 번에 팀을 배정할 수 있는 최대 건수(코드·상태 정의서 17.5). */
const BULK_LIMIT = 100;

export function OpsTicketList() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { options, staff } = useTicketOptions();
  const [query, setQuery] = useState(params.get("query") ?? "");
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Map<string, Item>>(new Map());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [tick, setTick] = useState(0);

  const filterString = pickFilters(new URLSearchParams(params.toString()));
  const filters = new URLSearchParams(filterString);
  const get = (key: (typeof FILTERS)[number]) => filters.get(key) ?? "";

  function apply(change: Record<string, string | null>, replaceAll = false) {
    const next = new URLSearchParams(replaceAll ? "" : filterString);
    for (const [key, value] of Object.entries(change)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    // 프로젝트를 비우면 주기 조건도 뜻이 없다.
    if (!next.get("project")) next.delete("cycle");
    const text = next.toString();
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
  }

  function load(after: string | null) {
    return fetchPage(filterString, after).then(
      (page) => {
        setItems((before) => (after ? [...before, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setState("ready");
      },
      (failure) => {
        setError(failureText(failure));
        setState("error");
      },
    );
  }
  // 조건이 바뀌면 처음부터 다시 읽는다.
  useEffect(() => {
    fetchPage(filterString, null).then(
      (page) => {
        setItems(page.items);
        setCursor(page.nextCursor);
        setState("ready");
      },
      (failure) => {
        setError(failureText(failure));
        setState("error");
      },
    );
  }, [filterString, tick]);

  // 칩: 지금 걸린 조건을 사람이 읽는 말로.
  const teamName = (id: string) => (id === "none" ? "팀 미지정" : (staff.teams.find((t) => t.id === id)?.name ?? "선택한 팀"));
  const personName = (id: string) => (id === "me" ? "나" : id === "none" ? "미배정" : (staff.people.find((p) => p.id === id)?.name ?? "선택한 사람"));
  const customerName = (id: string) => (id === "none" ? "고객사 없음" : (options?.customers.find((c) => c.id === id)?.name ?? "선택한 고객사"));
  const projectOf = (id: string) => staff.projects.find((p) => p.id === id);
  const chipText: Record<string, (value: string) => string> = {
    query: (v) => `검색: ${v}`,
    status: (v) => `상태: ${names(v, STATUS_NAMES)}`,
    open: () => "미처리",
    channel: (v) => `접수 경로: ${names(v, CHANNEL_NAMES)}`,
    type: (v) => `유형: ${names(v, TYPE_NAMES)}`,
    priority: (v) => `우선순위: ${names(v, PRIORITY_NAMES)}`,
    team: (v) => `팀: ${teamName(v)}`,
    assignee: (v) => `담당자: ${personName(v)}`,
    customer: (v) => `고객사: ${customerName(v)}`,
    project: (v) => `프로젝트: ${projectOf(v)?.name ?? "선택한 프로젝트"}`,
    cycle: (v) => (v === "backlog" ? "백로그" : `주기 ${projectOf(get("project"))?.cycle?.id === v ? projectOf(get("project"))!.cycle!.number : ""}`.trim()),
    age: (v) => `접수 후 ${AGE_NAMES[v] ?? v}`,
    createdOn: (v) => `접수일: ${v}`,
    resolvedOn: (v) => `해결일: ${v}`,
    drafts: () => "답변 초안 승인 대기",
    reopenRequested: () => "재오픈 요청",
    transfer: () => "GitHub 이관 확인 필요",
    sla: (v) => (v === "breached" ? "SLA 초과" : v === "warning" ? "SLA 임박" : `SLA: ${v}`),
  };
  const chips = FILTERS.filter((key) => key !== "sort" && filters.get(key));

  // 고르기 칸. 주소에 여러 값(쉼표)이 있으면 그 값을 선택지로 하나 더 보여 준다.
  const select = (id: (typeof FILTERS)[number], label: string, choices: [string, string][], table?: Record<string, string>) => {
    const value = get(id);
    const extra = value && !choices.some(([code]) => code === value) ? [[value, table ? names(value, table) : chipText[id](value)] as [string, string]] : [];
    return (
      <div className="w-40">
        <Select id={`filter-${id}`} labelText={label} size="md" value={value} onChange={(e) => apply({ [id]: e.target.value })}>
          <SelectItem value="" text="전체" />
          {[...choices, ...extra].map(([code, text]) => (
            <SelectItem key={code} value={code} text={text} />
          ))}
        </Select>
      </div>
    );
  };
  const statusValue = get("status") || (get("open") === "true" ? "open" : "");

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-(--cds-text-secondary)">바로 보기</span>
        {VIEWS.map((view) => (
          <button
            key={view.label}
            type="button"
            className="rounded-full border border-(--cds-border-strong-01) bg-app-surface px-3 py-1 text-sm text-(--cds-text-primary) hover:border-(--cds-link-primary) hover:bg-app-info-tint hover:text-(--cds-link-primary) focus-visible:outline focus-visible:outline-2 focus-visible:outline-(--cds-focus)"
            onClick={() => {
              setQuery("");
              apply(view.params, true);
            }}
          >
            {view.label}
          </button>
        ))}
      </div>
      <SavedViews
        filterString={filterString}
        teams={staff.teams}
        onApply={(params) => {
          setQuery(params.query ?? "");
          apply(params, true);
        }}
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <form
          className="min-w-64 flex-1"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            apply({ query: query.trim().length >= 2 ? query.trim() : null });
          }}
        >
          <Search id="query" labelText="검색" placeholder="제목 또는 번호 (2자 이상, Enter)" size="md" value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => apply({ query: null })} />
        </form>
        <div className="w-40">
          <Select
            id="filter-status"
            labelText="상태"
            size="md"
            value={statusValue}
            onChange={(e) => {
              const value = e.target.value;
              apply({ open: value === "open" ? "true" : null, status: value && value !== "open" ? value : null });
            }}
          >
            <SelectItem value="" text="전체" />
            <SelectItem value="open" text="미처리 (해결·종료 제외)" />
            {Object.entries(STATUS_NAMES).map(([code, name]) => (
              <SelectItem key={code} value={code} text={name} />
            ))}
            {get("status") && !STATUS_NAMES[get("status")] ? <SelectItem value={get("status")} text={names(get("status"), STATUS_NAMES)} /> : null}
          </Select>
        </div>
        {select("channel", "접수 경로", Object.entries(CHANNEL_NAMES), CHANNEL_NAMES)}
        {select("type", "유형", Object.entries(TYPE_NAMES), TYPE_NAMES)}
        {select("priority", "우선순위", Object.entries(PRIORITY_NAMES), PRIORITY_NAMES)}
        {select("team", "담당 팀", [["none", "팀 미지정"], ...staff.teams.map((t) => [t.id, t.name] as [string, string])])}
        {select("assignee", "담당자", [["me", "나"], ["none", "미배정"], ...staff.people.map((p) => [p.id, p.name] as [string, string])])}
        {select("customer", "고객사", [["none", "고객사 없음"], ...(options?.customers ?? []).map((c) => [c.id, c.name] as [string, string])])}
        {select("project", "프로젝트", staff.projects.map((p) => [p.id, p.name] as [string, string]))}
        <div className="w-40">
          <Select id="filter-sort" labelText="정렬" size="md" value={get("sort") || "updated"} onChange={(e) => apply({ sort: e.target.value === "updated" ? null : e.target.value })}>
            <SelectItem value="updated" text="최근 바뀐 순" />
            <SelectItem value="oldest" text="접수 오래된 순" />
          </Select>
        </div>
      </div>
      {chips.length ? (
        <div className="mb-3 flex flex-wrap items-center gap-1">
          {chips.map((key) => (
            <DismissibleTag
              key={key}
              type="high-contrast"
              size="md"
              text={chipText[key](filters.get(key)!)}
              dismissTooltipLabel="조건 빼기"
              onClose={() => {
                if (key === "query") setQuery("");
                apply({ [key]: null });
              }}
            />
          ))}
          <Button
            kind="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              apply({}, true);
            }}
          >
            조건 모두 지우기
          </Button>
        </div>
      ) : null}
      {state === "error" ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      <div className="mb-2 flex min-h-10 flex-wrap items-center gap-3 bg-app-surface-muted px-3 py-1 text-sm" aria-live="polite">
        {selected.size ? (
          <>
            <span>
              <strong>{selected.size}건</strong> 선택{selected.size >= BULK_LIMIT ? ` (최대 ${BULK_LIMIT}건)` : ""}
            </span>
            <Button size="sm" onClick={() => setBulkOpen(true)}>
              팀 배정
            </Button>
            <Button size="sm" kind="ghost" onClick={() => setSelected(new Map())}>
              선택 해제
            </Button>
          </>
        ) : (
          <span className="text-(--cds-text-secondary)">티켓을 골라 담당 팀을 한 번에 배정할 수 있습니다(최대 {BULK_LIMIT}건).</span>
        )}
      </div>
      <ScrollableRegion label="티켓 목록 가로 스크롤">
        <Table aria-label="티켓 목록" size="md">
          <TableHead>
            <TableRow>
              <TableHeader className="w-10">
                <Checkbox
                  id="select-all"
                  labelText="보이는 티켓 모두 선택"
                  hideLabel
                  checked={items.length > 0 && items.slice(0, BULK_LIMIT).every((item) => selected.has(item.id))}
                  indeterminate={selected.size > 0 && !items.slice(0, BULK_LIMIT).every((item) => selected.has(item.id))}
                  disabled={items.length === 0}
                  onChange={(_, { checked }) => setSelected(checked ? new Map(items.slice(0, BULK_LIMIT).map((item) => [item.id, item])) : new Map())}
                />
              </TableHeader>
              <TableHeader>번호</TableHeader>
              <TableHeader>제목</TableHeader>
              <TableHeader>우선순위</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>팀</TableHeader>
              <TableHeader>담당자</TableHeader>
              <TableHeader>고객사</TableHeader>
              <TableHeader>확인 필요</TableHeader>
              <TableHeader>최근 변경</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell>
                  <Checkbox
                    id={`select-${item.id}`}
                    labelText={`${item.number} 선택`}
                    hideLabel
                    checked={selected.has(item.id)}
                    disabled={!selected.has(item.id) && selected.size >= BULK_LIMIT}
                    onChange={(_, { checked }) =>
                      setSelected((current) => {
                        const next = new Map(current);
                        if (checked) next.set(item.id, item);
                        else next.delete(item.id);
                        return next;
                      })
                    }
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap font-mono">{item.number}</TableCell>
                <TableCell>
                  <Link className="cds--link" href={`/ops/tickets/${item.id}`}>
                    {item.title}
                  </Link>
                  <div className="text-xs text-(--cds-text-secondary)">{TYPE_NAMES[item.type]}</div>
                </TableCell>
                <TableCell>
                  <Tag type={PRIORITY_TAGS[item.priority]} size="sm">
                    {PRIORITY_NAMES[item.priority]}
                  </Tag>
                </TableCell>
                <TableCell>
                  <Tag type={STATUS_TAGS[item.status]} size="sm">
                    {STATUS_NAMES[item.status]}
                  </Tag>
                </TableCell>
                <TableCell>{item.team?.name ?? "—"}</TableCell>
                <TableCell>{item.assignee?.name ?? <span className="text-app-danger">미배정</span>}</TableCell>
                <TableCell>{item.customer?.name ?? "—"}</TableCell>
                <TableCell>
                  {item.pendingDrafts ? (
                    <Tag type="purple" size="sm">
                      초안 {item.pendingDrafts}
                    </Tag>
                  ) : null}
                  {item.reopenRequested ? (
                    <Tag type="red" size="sm">
                      재오픈 요청
                    </Tag>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(item.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ScrollableRegion>
      {state === "ready" && items.length === 0 ? (
        <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">{chips.length ? "조건에 맞는 티켓이 없습니다." : "아직 티켓이 없습니다."}</p>
      ) : null}
      {cursor ? (
        <div className="mt-4">
          <Button kind="tertiary" size="md" onClick={() => void load(cursor)}>
            더 보기
          </Button>
        </div>
      ) : null}
      {bulkOpen ? (
        <BulkTeamModal
          tickets={[...selected.values()]}
          teams={staff.teams}
          onClose={(changed) => {
            setBulkOpen(false);
            if (changed) {
              setSelected(new Map());
              setTick((n) => n + 1);
            }
          }}
        />
      ) : null}
    </div>
  );
}
