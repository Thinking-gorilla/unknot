"use client";

import { Button, InlineNotification, Select, SelectItem, SkeletonText, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText, PROBLEM_STATUS_NAMES, PROBLEM_STATUS_TAGS } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

export type ProblemRow = {
  id: string;
  number: string;
  title: string;
  service: string;
  status: string;
  owner: { id: string; name: string } | null;
  ticketCount: number;
  taskCount: number;
  updatedAt: string;
};
type Filters = { q: string; status: string; ownerId: string; service: string };
type Page = { items: ProblemRow[]; nextCursor: string | null };

const pathOf = (filters: Filters, cursor?: string | null) => {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) if (value.trim()) query.set(name, value.trim());
  if (cursor) query.set("cursor", cursor);
  return query;
};

/** SCR-41 문제 목록과 등록. 검색 조건은 주소에 남긴다. */
export function Problems({ initial }: { initial: Filters }) {
  const { staff } = useTicketOptions();
  const [filters, setFilters] = useState<Filters>(initial);
  const [form, setForm] = useState<Filters>(initial);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let live = true;
    const query = pathOf(filters);
    window.history.replaceState(null, "", `/ops/problems${query.size ? `?${query}` : ""}`);
    api<Page>("GET", `/problems${query.size ? `?${query}` : ""}`).then(
      (next) => {
        if (!live) return;
        setPage(next);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [filters]);

  const apply = (next: Filters) => {
    setPage(null);
    setForm(next);
    setFilters(next);
  };
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<Page>("GET", `/problems?${pathOf(filters, page.nextCursor)}`);
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  };
  const filtered = Object.values(filters).some((v) => v.trim());

  return (
    <div>
      <form
        className="mb-4 flex flex-wrap items-end gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply(form);
        }}
      >
        <div className="min-w-56 flex-1">
          <TextInput id="problem-q" labelText="문제 검색" placeholder="PRB-3 또는 제목 일부" maxLength={200} value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} />
        </div>
        <div className="w-40">
          <Select id="problem-status" labelText="상태" value={form.status} onChange={(e) => apply({ ...form, status: e.target.value })}>
            <SelectItem value="" text="전체" />
            {Object.entries(PROBLEM_STATUS_NAMES).map(([value, text]) => (
              <SelectItem key={value} value={value} text={text} />
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select id="problem-owner" labelText="담당자" value={form.ownerId} onChange={(e) => apply({ ...form, ownerId: e.target.value })}>
            <SelectItem value="" text="전체" />
            {staff.people.map((person) => (
              <SelectItem key={person.id} value={person.id} text={person.name} />
            ))}
          </Select>
        </div>
        <div className="w-44">
          <TextInput id="problem-service" labelText="서비스" placeholder="예: 결제" maxLength={100} value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })} />
        </div>
        <Button type="submit" size="md" kind="tertiary">
          검색
        </Button>
        <div className="ml-auto">
          <Button size="md" onClick={() => setCreating(true)}>
            새 문제 등록
          </Button>
        </div>
      </form>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={5} />
      ) : page.items.length === 0 ? (
        <div className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">
          {filtered ? (
            <>
              <p>검색 결과가 없습니다. 다른 검색어를 넣거나 필터를 초기화하세요.</p>
              <Button className="mt-3" kind="ghost" size="sm" onClick={() => apply({ q: "", status: "", ownerId: "", service: "" })}>
                필터 초기화
              </Button>
            </>
          ) : (
            "등록한 문제가 없습니다. 같은 원인으로 보이는 장애가 반복되면 문제로 등록해 조사하세요."
          )}
        </div>
      ) : (
        <>
          <Table size="md" aria-label="문제 목록">
            <TableHead>
              <TableRow>
                <TableHeader>문제 번호</TableHeader>
                <TableHeader>제목</TableHeader>
                <TableHeader>서비스</TableHeader>
                <TableHeader>상태</TableHeader>
                <TableHeader>담당자</TableHeader>
                <TableHeader>연결</TableHeader>
                <TableHeader>최근 수정</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {page.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap font-mono">{row.number}</TableCell>
                  <TableCell>
                    <Link className="cds--link" href={`/ops/problems/${row.id}`}>
                      {row.title}
                    </Link>
                  </TableCell>
                  <TableCell>{row.service}</TableCell>
                  <TableCell>
                    <Tag size="sm" type={PROBLEM_STATUS_TAGS[row.status] ?? "gray"}>
                      {PROBLEM_STATUS_NAMES[row.status] ?? row.status}
                    </Tag>
                  </TableCell>
                  <TableCell>{row.owner?.name ?? <span className="text-(--cds-text-helper)">없음</span>}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">
                    티켓 {row.ticketCount} · 작업 {row.taskCount}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(row.updatedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {page.nextCursor ? (
            <Button className="mt-3" size="md" kind="ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? "불러오는 중…" : "더 보기"}
            </Button>
          ) : null}
        </>
      )}
      {creating ? <CreateProblem onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function CreateProblem({ onClose }: { onClose(): void }) {
  const router = useRouter();
  const { staff } = useTicketOptions();
  const [form, setForm] = useState({ title: "", service: "", symptom: "", ownerId: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  return (
    <Modal
      open
      size="md"
      modalHeading="새 문제 등록"
      primaryButtonText={busy ? "등록하는 중…" : "등록"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !form.title.trim() || !form.service.trim() || !form.symptom.trim()}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          const made = await api<{ id: string }>("POST", "/problems", {
            body: { title: form.title.trim(), service: form.service.trim(), symptom: form.symptom.trim(), ...(form.ownerId ? { ownerId: form.ownerId } : {}) },
          });
          router.push(`/ops/problems/${made.id}`);
        } catch (failure) {
          setError(failure instanceof ApiFailure && failure.fieldCode("ownerId") ? "고를 수 없는 담당자입니다. 활성 관리자·담당자만 고를 수 있습니다." : failureText(failure));
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        <p className="text-sm">조사 대기 상태로 등록합니다. 원인은 조사한 뒤 상세에서 적습니다.</p>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <TextInput id="new-problem-title" labelText="제목" placeholder="결제 승인 지연이 반복됨" maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} />
        <TextInput id="new-problem-service" labelText="서비스" placeholder="결제" maxLength={100} value={form.service} onChange={(e) => set({ service: e.target.value })} />
        <TextArea id="new-problem-symptom" labelText="관찰된 증상" rows={4} maxCount={10000} enableCounter value={form.symptom} onChange={(e) => set({ symptom: e.target.value })} />
        <Select id="new-problem-owner" labelText="담당자 (선택)" value={form.ownerId} onChange={(e) => set({ ownerId: e.target.value })}>
          <SelectItem value="" text="담당자 없음" />
          {staff.people.map((person) => (
            <SelectItem key={person.id} value={person.id} text={person.name} />
          ))}
        </Select>
      </Stack>
    </Modal>
  );
}
