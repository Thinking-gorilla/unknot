"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { Button, InlineNotification, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useViewer } from "@/components/viewer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, failureText, fieldText, STAGE_NAMES } from "@/lib/api";

type ProjectRow = {
  id: string;
  name: string;
  isActive: boolean;
  goal: string | null;
  targetDate: string | null;
  owner: { name: string } | null;
  openTickets: number;
  openTasks: number;
  currentCycle: { id: string; number: number; stage: string } | null;
};
type NewProject = { name: string; goal: string; targetDate: string; description: string };

/** SCR-21 프로젝트 목록과 등록. */
export function Projects() {
  const router = useRouter();
  const mine = useViewer()?.viewMode === "personal";
  const [active, setActive] = useState("true");
  const [items, setItems] = useState<ProjectRow[] | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<NewProject | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api<{ items: ProjectRow[] }>("GET", `/projects?${new URLSearchParams({ ...(active ? { active } : {}), ...(mine ? { mine: "true" } : {}) })}`).then(
        (page) => setItems(page.items),
        (problem) => setError(failureText(problem)),
      ),
    [active, mine],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    if (!draft) return;
    setBusy(true);
    setFailure(null);
    try {
      const project = await api<{ id: string }>("POST", "/projects", {
        body: {
          name: draft.name.trim(),
          ...(draft.goal.trim() ? { goal: draft.goal.trim() } : {}),
          ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
          ...(draft.targetDate ? { targetDate: draft.targetDate } : {}),
        },
      });
      router.push(`/ops/projects/${project.id}`);
      router.refresh();
    } catch (problem) {
      setFailure(problem);
      setBusy(false);
    }
  }
  const invalid = (name: string) => {
    const code = failure instanceof ApiFailure ? failure.fieldCode(name) : undefined;
    return { invalid: !!code, invalidText: code === "DUPLICATE" ? "같은 이름의 활성 프로젝트가 있습니다." : fieldText(code) };
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div className="w-40">
          <Select id="project-active" labelText="상태" size="md" value={active} onChange={(e) => setActive(e.target.value)}>
            <SelectItem value="true" text="활성" />
            <SelectItem value="false" text="비활성" />
            <SelectItem value="" text="전체" />
          </Select>
        </div>
        <Button size="md" onClick={() => setDraft({ name: "", goal: "", targetDate: "", description: "" })}>
          새 프로젝트
        </Button>
      </div>
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
      <ScrollableRegion label="프로젝트 목록 가로 스크롤">
        <Table aria-label="프로젝트" size="md">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>담당자</TableHeader>
              <TableHeader>현재 주기</TableHeader>
              <TableHeader>목표일</TableHeader>
              <TableHeader>미처리 티켓</TableHeader>
              <TableHeader>남은 작업</TableHeader>
              <TableHeader>상태</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {(items ?? []).map((project) => (
              <TableRow key={project.id}>
                <TableCell>
                  <Link className="cds--link" href={`/ops/projects/${project.id}`}>
                    {project.name}
                  </Link>
                  {project.goal ? <div className="text-xs text-(--cds-text-helper)">{project.goal}</div> : null}
                </TableCell>
                <TableCell>{project.owner?.name ?? "—"}</TableCell>
                <TableCell>{project.currentCycle ? `주기 ${project.currentCycle.number} · ${STAGE_NAMES[project.currentCycle.stage]}` : "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{project.targetDate ?? "—"}</TableCell>
                <TableCell>
                  <Link className="cds--link" href={`/ops/tickets?project=${project.id}&open=true`}>
                    {project.openTickets}
                  </Link>
                </TableCell>
                <TableCell>{project.openTasks}</TableCell>
                <TableCell>
                  <Tag type={project.isActive ? "green" : "gray"} size="sm">
                    {project.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ScrollableRegion>
      {items && items.length === 0 ? (
        <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">
          {active === "true" ? "활성 프로젝트가 없습니다. 새 프로젝트를 등록하세요." : "프로젝트가 없습니다."}
        </p>
      ) : null}
      <Modal
        open={!!draft}
        modalHeading="새 프로젝트"
        primaryButtonText="등록"
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !draft?.name.trim()}
        onRequestClose={() => {
          setDraft(null);
          setFailure(null);
        }}
        onRequestSubmit={() => void create()}
      >
        {draft ? (
          <Stack gap={5}>
            <p className="text-sm">등록한 사람이 프로젝트 담당자가 되고 첫 주기가 계획 단계로 시작합니다.</p>
            {failure && !(failure instanceof ApiFailure && failure.fields.length) ? <InlineNotification kind="error" lowContrast hideCloseButton title={failureText(failure)} role="alert" /> : null}
            <TextInput id="np-name" labelText="이름" maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} {...invalid("name")} />
            <TextInput id="np-goal" labelText="목표 (선택)" maxLength={500} value={draft.goal} onChange={(e) => setDraft({ ...draft, goal: e.target.value })} {...invalid("goal")} />
            <TextInput id="np-target" type="date" labelText="목표일 (선택)" value={draft.targetDate} onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })} {...invalid("targetDate")} />
            <TextArea id="np-description" labelText="설명 (선택)" rows={3} maxCount={2000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} {...invalid("description")} />
          </Stack>
        ) : null}
      </Modal>
    </div>
  );
}
