"use client";

import {
  Button,
  InlineNotification,
  OverflowMenu,
  OverflowMenuItem,
  SkeletonText,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
  TextArea,
  TextInput,
  Toggle,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, dateTime, failureText, fieldText } from "@/lib/api";

type Template = {
  id: string;
  scope: "shared" | "personal";
  name: string;
  body: string;
  version: number;
  updatedBy: { name: string };
  updatedAt: string;
  archivedAt: string | null;
  can: ("edit" | "archive" | "restore")[];
};
type Page = { items: Template[]; limits: { shared: number; personal: number; name: number; body: number }; variables: string[]; canManageShared: boolean };
type Form = { id: string | null; scope: Template["scope"]; name: string; body: string; version: number };

const preview = (body: string) => (body.length > 80 ? `${body.slice(0, 80).replace(/\s+/g, " ")}…` : body.replace(/\s+/g, " "));

/** SCR-50 답변 템플릿(F-28). 공용은 관리자가, 개인은 만든 사람이 관리한다. 지우지 않고 보관한다. */
export function ReplyTemplates() {
  const [page, setPage] = useState<Page | null>(null);
  const [tab, setTab] = useState<Template["scope"]>("shared");
  const [archived, setArchived] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  // 닫히는 동안에도 제목·내용이 바뀌지 않게 양식은 두고 열림만 끈다.
  const [formOpen, setFormOpen] = useState(false);
  const openForm = (next: Form) => {
    setFormError({});
    setForm(next);
    setFormOpen(true);
  };
  const [formError, setFormError] = useState<{ name?: string; body?: string; general?: string }>({});
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      api<Page>("GET", `/reply-templates${archived ? "?archived=true" : ""}`).then(
        (data) => setPage(data),
        (failure) => setNote({ kind: "error", text: failureText(failure) }),
      ),
    [archived],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const items = (page?.items ?? []).filter((item) => item.scope === tab);
  const active = items.filter((item) => !item.archivedAt).length;
  const canAdd = tab === "personal" || !!page?.canManageShared;

  async function save() {
    if (!form) return;
    setBusy(true);
    setFormError({});
    try {
      if (form.id) {
        await api("PATCH", `/reply-templates/${form.id}`, { body: { expectedVersion: form.version, name: form.name, body: form.body } });
      } else {
        await api("POST", "/reply-templates", { body: { scope: form.scope, name: form.name, body: form.body } });
      }
      setNote({ kind: "success", text: form.id ? `"${form.name.trim()}" 템플릿을 고쳤습니다.` : `"${form.name.trim()}" 템플릿을 만들었습니다.` });
      setFormOpen(false);
      await reload();
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.fields.length) {
        const byField = Object.fromEntries(failure.fields.map((f) => [f.field, f.code === "DUPLICATE" ? "같은 이름의 템플릿이 있습니다." : f.code === "NOT_ALLOWED" && f.field === "name" ? "템플릿을 더 만들 수 없습니다. 쓰지 않는 템플릿을 보관해 주세요." : fieldText(f.code)]));
        setFormError(byField);
      } else setFormError({ general: failure instanceof ApiFailure && failure.code === "VERSION_CONFLICT" ? "다른 사람이 먼저 고쳤습니다. 창을 닫고 다시 열어 주세요." : failureText(failure) });
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive(item: Template) {
    const archive = !item.archivedAt;
    try {
      await api("POST", `/reply-templates/${item.id}/${archive ? "archive" : "restore"}`);
      setNote({ kind: "success", text: archive ? `"${item.name}" 템플릿을 보관했습니다. 답변 작성 창에서 더 보이지 않습니다.` : `"${item.name}" 템플릿을 되살렸습니다.` });
      await reload();
    } catch (failure) {
      const duplicate = failure instanceof ApiFailure && failure.fields.some((f) => f.code === "DUPLICATE");
      setNote({ kind: "error", text: duplicate ? "같은 이름의 템플릿이 있어 되살릴 수 없습니다. 먼저 이름을 바꿔 주세요." : failureText(failure) });
    }
  }

  const panel = (
    <>
      <div className="my-4 flex flex-wrap items-center gap-4">
        {canAdd ? (
          <Button size="md" onClick={() => openForm({ id: null, scope: tab, name: "", body: "", version: 0 })}>
            템플릿 추가
          </Button>
        ) : null}
        <Toggle id="templates-archived" size="sm" labelText="보관한 것 보기" labelA="보관한 것 보기" labelB="보관한 것 보기" hideLabel toggled={archived} onToggle={setArchived} />
        <p className="text-sm text-(--cds-text-secondary)">
          {tab === "shared"
            ? page?.canManageShared
              ? `조직의 모든 담당자가 씁니다. ${active}/${page.limits.shared}개`
              : "조직이 함께 쓰는 템플릿입니다. 관리자만 고칠 수 있습니다."
            : `나만 보고 씁니다. ${active}/${page?.limits.personal ?? 50}개`}
        </p>
      </div>
      {!page ? (
        <SkeletonText paragraph lineCount={5} />
      ) : items.length === 0 ? (
        <p className="border-b border-(--cds-border-subtle-00) bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">
          {tab === "shared" ? "공용 템플릿이 없습니다." : "내 템플릿이 없습니다. 자주 쓰는 답변을 저장해 두면 답변 작성 창에서 골라 넣을 수 있습니다."}
        </p>
      ) : (
        <Table size="md" aria-label={tab === "shared" ? "공용 템플릿" : "내 템플릿"}>
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>본문</TableHeader>
              <TableHeader>고친 사람</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell>
                  {item.name}
                  {item.archivedAt ? (
                    <Tag className="ml-2" size="sm" type="gray">
                      보관함
                    </Tag>
                  ) : null}
                </TableCell>
                <TableCell className="max-w-md text-(--cds-text-secondary)">{preview(item.body)}</TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  {item.updatedBy.name}
                  <span className="block text-xs text-(--cds-text-helper)">{dateTime(item.updatedAt)}</span>
                </TableCell>
                <TableCell className="w-12">
                  {item.can.length ? (
                    <OverflowMenu size="sm" flipped aria-label={`${item.name} 메뉴`}>
                      {item.can.includes("edit") ? (
                        <OverflowMenuItem itemText="고치기" onClick={() => openForm({ id: item.id, scope: item.scope, name: item.name, body: item.body, version: item.version })} />
                      ) : null}
                      {item.can.includes("archive") ? <OverflowMenuItem itemText="보관" onClick={() => void toggleArchive(item)} /> : null}
                      {item.can.includes("restore") ? <OverflowMenuItem itemText="되살리기" onClick={() => void toggleArchive(item)} /> : null}
                    </OverflowMenu>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );

  return (
    <div>
      {note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role="status" onCloseButtonClick={() => setNote(null)} /> : null}
      <Tabs selectedIndex={tab === "shared" ? 0 : 1} onChange={({ selectedIndex }) => setTab(selectedIndex === 0 ? "shared" : "personal")}>
        <TabList aria-label="템플릿 범위">
          <Tab>공용</Tab>
          <Tab>내 템플릿</Tab>
        </TabList>
        <TabPanels>
          <TabPanel>{tab === "shared" ? panel : null}</TabPanel>
          <TabPanel>{tab === "personal" ? panel : null}</TabPanel>
        </TabPanels>
      </Tabs>

      <Modal
        open={formOpen}
        size="md"
        modalHeading={form?.id ? "템플릿 고치기" : form?.scope === "shared" ? "공용 템플릿 추가" : "내 템플릿 추가"}
        primaryButtonText={busy ? "저장하는 중…" : "저장"}
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !form?.name.trim() || !form?.body.trim()}
        onRequestClose={() => setFormOpen(false)}
        onRequestSubmit={() => void save()}
      >
        {form ? (
          <Stack gap={5}>
            {formError.general ? <InlineNotification kind="error" lowContrast hideCloseButton title={formError.general} /> : null}
            <TextInput
              id="template-name"
              labelText="이름"
              helperText="답변 작성 창에서 찾을 때 보이는 이름입니다."
              maxLength={page?.limits.name ?? 80}
              value={form.name}
              invalid={!!formError.name}
              invalidText={formError.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
            <TextArea
              id="template-body"
              labelText="본문"
              rows={10}
              maxCount={page?.limits.body ?? 20000}
              enableCounter
              value={form.body}
              invalid={!!formError.body}
              invalidText={formError.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
            />
            <div className="text-sm text-(--cds-text-secondary)">
              <p className="mb-1">채움 항목: 넣으면 고를 때 그 티켓의 값으로 바뀝니다. 값이 없으면 그대로 남고 알려 줍니다.</p>
              <div className="flex flex-wrap gap-1">
                {(page?.variables ?? []).map((name) => (
                  <Button key={name} kind="ghost" size="sm" onClick={() => setForm({ ...form, body: `${form.body}{{${name}}}` })}>
                    {`{{${name}}}`}
                  </Button>
                ))}
              </div>
            </div>
          </Stack>
        ) : null}
      </Modal>
    </div>
  );
}
