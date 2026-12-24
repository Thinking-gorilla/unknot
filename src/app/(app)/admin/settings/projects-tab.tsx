"use client";

import { Button, CodeSnippet, InlineNotification, Select, SelectItem, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput, Toggle } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Form } from "./forms-tab";
import { ListStatus, Toolbar, useAction, useList, type Named } from "./settings-kit";

// ── 프로젝트와 위젯 ─────────────────────────────────────────────

export type Project = Named & { isActive: boolean; hasWidget: boolean };
type Widget = { projectId: string; formId: string | null; publicKey: string | null; isActive: boolean; allowedOrigins: string[]; version: number; installSnippet: string | null };

export function ProjectsTab({ forms }: { forms: Form[] }) {
  const router = useRouter();
  const list = useList<Project>("/admin/projects");
  const { run, banner, busy } = useAction();
  const [name, setName] = useState("");
  const [widget, setWidget] = useState<(Widget & { projectName: string; origins: string; pickedForm: string }) | null>(null);
  const customerForms = forms.filter((form) => form.customer);

  async function open(project: Project) {
    await run(async () => {
      const current = await api<Widget>("GET", `/admin/projects/${project.id}/widget`);
      setWidget({ ...current, projectName: project.name, origins: current.allowedOrigins.join("\n"), pickedForm: current.formId ?? customerForms[0]?.id ?? "" });
    });
  }
  async function save() {
    if (!widget) return;
    const allowedOrigins = widget.origins.split(/\s+/).filter(Boolean);
    const ok = await run(async () => {
      const saved = await api<Widget>("PUT", `/admin/projects/${widget.projectId}/widget`, {
        body: { expectedVersion: widget.version, isActive: widget.isActive, allowedOrigins, ...(widget.version === 0 ? { formId: widget.pickedForm } : {}) },
      });
      setWidget({ ...widget, ...saved, origins: saved.allowedOrigins.join("\n") });
    }, "위젯 설정을 저장했습니다.");
    if (ok) void list.reload();
  }

  return (
    <>
      {widget ? null : banner}
      <Toolbar>
        <div className="w-72">
          <TextInput id="project-name" labelText="새 프로젝트 이름" size="md" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim() || busy}
          onClick={async () => {
            if (await run(() => api("POST", "/admin/projects", { body: { name } }), "프로젝트를 만들었습니다.")) {
              setName("");
              void list.reload();
              router.refresh();
            }
          }}
        >
          추가
        </Button>
      </Toolbar>
      <ListStatus list={list} empty="프로젝트가 없습니다. 고객사 사이트에 접수 위젯을 달려면 프로젝트를 먼저 만드세요." />
      {list.items.length ? (
        <Table size="md" aria-label="프로젝트">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>위젯</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((project) => (
              <TableRow key={project.id}>
                <TableCell>{project.name}</TableCell>
                <TableCell>{project.hasWidget ? "설정함" : "—"}</TableCell>
                <TableCell>
                  <Tag type={project.isActive ? "green" : "gray"} size="sm">
                    {project.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell>
                  <Button kind="ghost" size="sm" disabled={busy} onClick={() => void open(project)}>
                    위젯 설정
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal open={!!widget} size="md" modalHeading={`${widget?.projectName ?? ""} 위젯`} primaryButtonText="저장" secondaryButtonText="닫기" primaryButtonDisabled={busy || (widget?.version === 0 && !widget.pickedForm)} onRequestClose={() => setWidget(null)} onRequestSubmit={() => void save()}>
        {widget ? (
          <Stack gap={5}>
            {banner}
            {widget.version === 0 ? (
              customerForms.length ? (
                <Select id="widget-form" labelText="연결할 양식" helperText="고객사가 있는 양식만 고를 수 있습니다. 한 번 연결하면 바꿀 수 없습니다." value={widget.pickedForm} onChange={(e) => setWidget({ ...widget, pickedForm: e.target.value })}>
                  {customerForms.map((form) => (
                    <SelectItem key={form.id} value={form.id} text={`${form.name} · ${form.customer!.name}`} />
                  ))}
                </Select>
              ) : (
                <InlineNotification kind="warning" lowContrast hideCloseButton title="고객사가 있는 공개 양식이 필요합니다." subtitle="공개 양식 탭에서 접수 범위를 고객사로 정한 양식을 먼저 만드세요." />
              )
            ) : null}
            <TextArea id="widget-origins" labelText="허용 사이트" helperText="위젯을 달 사이트의 주소를 한 줄에 하나씩. https:// 로 시작해야 하고 경로는 넣지 않습니다. 예: https://shop.example.com" rows={3} value={widget.origins} onChange={(e) => setWidget({ ...widget, origins: e.target.value })} />
            <Toggle id="widget-active" labelText="접수 받기" labelA="꺼짐" labelB="켜짐" toggled={widget.isActive} onToggle={(checked) => setWidget({ ...widget, isActive: checked })} />
            {widget.installSnippet ? (
              <div>
                <p className="cds--label">설치 코드</p>
                <p className="cds--label-description">고객사 사이트의 &lt;/body&gt; 앞에 넣습니다.</p>
                <CodeSnippet type="multi" feedback="복사했습니다">
                  {widget.installSnippet}
                </CodeSnippet>
              </div>
            ) : null}
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}
