"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, Stack, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { useState } from "react";
import { MembersEdit } from "@/components/project-members-edit";
import { useReauth } from "@/components/reauth";
import { api } from "@/lib/api";
import { Empty, Toolbar, useAction, useList, type Named } from "../settings/settings-kit";
import { UsersTab } from "../settings/users-tab";

type Project = Named & { isActive: boolean };
type ProjectWithMembers = Named & { members: { id: string; name: string; role: "owner" | "member" }[] };

function ProjectMembers({ projects }: { projects: Project[] }) {
  const [selected, setSelected] = useState("");
  const [project, setProject] = useState<ProjectWithMembers | null>(null);
  const { run, banner } = useAction();
  return (
    <>
      {banner}
      <Toolbar>
        <Select id="access-project" labelText="프로젝트" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <SelectItem value="" text="프로젝트 선택" />
          {projects.map((item) => <SelectItem key={item.id} value={item.id} text={item.isActive ? item.name : `${item.name} (비활성)`} />)}
        </Select>
        <Button size="md" disabled={!selected} onClick={() => void run(async () => {
          setProject(await api<ProjectWithMembers>("GET", `/projects/${selected}`));
        })}>구성원 편집</Button>
      </Toolbar>
      {project ? <MembersEdit project={project} onClose={() => setProject(null)} run={run} /> : null}
    </>
  );
}

function CustomerMapping({ customers, projects }: { customers: Named[]; projects: Project[] }) {
  const [selected, setSelected] = useState("");
  return (
    <Stack gap={5}>
      <Toolbar>
        <Select id="mapping-customer" labelText="고객사" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <SelectItem value="" text="고객사 선택" />
          {customers.map((customer) => <SelectItem key={customer.id} value={customer.id} text={customer.name} />)}
        </Select>
      </Toolbar>
      {selected ? <MappingEditor key={selected} customerId={selected} projects={projects} /> : null}
    </Stack>
  );
}

function MappingEditor({ customerId, projects }: { customerId: string; projects: Project[] }) {
  const path = `/admin/customers/${customerId}/projects`;
  const [mapping, setMapping] = useState<{ before: Project[]; selected: string[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const { run, banner } = useAction();
  function applyMapping(items: Project[]) {
    setMapping({ before: items, selected: items.map(({ id }) => id) });
  }
  async function load() {
    await run(async () => applyMapping((await api<{ items: Project[] }>("GET", path)).items));
  }
  async function save() {
    if (!mapping || saving) return;
    setSaving(true);
    try {
      await run(async () => {
        const { items } = await api<{ items: Project[] }>("PUT", path, {
          body: { projectIds: mapping.selected, expectedProjectIds: mapping.before.map(({ id }) => id) },
        });
        applyMapping(items);
      }, "고객사의 접수 프로젝트를 저장했습니다.");
    } finally {
      setSaving(false);
    }
  }
  if (!mapping) return <>{banner}<div><Button size="md" onClick={() => void load()}>매칭 조회</Button></div></>;

  const options = [...projects.filter(({ isActive }) => isActive), ...mapping.before.filter(({ id }) => !projects.some((project) => project.isActive && project.id === id))];
  const changed = mapping.before.length !== mapping.selected.length || mapping.before.some(({ id }) => !mapping.selected.includes(id));
  return (
    <Stack gap={4}>
      {banner}
      <fieldset disabled={saving}>
        <legend className="cds--label">접수 프로젝트</legend>
        <p className="mb-3 text-sm text-(--cds-text-secondary)">활성 프로젝트가 하나면 새 포털·공개 양식·이메일 문의가 자동 연결됩니다. 여러 개면 담당자가 분류할 때 선택합니다.</p>
        {options.length === 0 ? <Empty text="연결할 프로젝트가 없습니다." /> : options.map((project) => (
          <Checkbox key={project.id} id={`mapping-${project.id}`} checked={mapping.selected.includes(project.id)}
            labelText={project.isActive ? project.name : `${project.name} (비활성)`}
            onChange={(_event, { checked }) => setMapping({
              ...mapping,
              selected: checked ? [...mapping.selected, project.id] : mapping.selected.filter((id) => id !== project.id),
            })}
          />
        ))}
      </fieldset>
      <Toolbar>
        <Button size="md" disabled={saving || !changed} onClick={() => void save()}>매칭 저장</Button>
        <Button size="md" kind="ghost" disabled={saving} onClick={() => void load()}>다시 조회</Button>
      </Toolbar>
    </Stack>
  );
}

export function AccessSettings({ viewerEmail }: { viewerEmail: string }) {
  const customers = useList<Named & { isActive: boolean }>("/admin/customers?limit=100");
  const projects = useList<Project>("/admin/projects");
  const { guarded, dialog } = useReauth();
  return (
    <>
      {customers.error ? <InlineNotification kind="error" lowContrast title={customers.error} /> : null}
      {projects.error ? <InlineNotification kind="error" lowContrast title={projects.error} /> : null}
      <Tabs>
        <TabList aria-label="사용자·권한" contained>
          <Tab>사용자</Tab>
          <Tab>프로젝트 구성원</Tab>
          <Tab>고객사·프로젝트 매칭</Tab>
        </TabList>
        <TabPanels>
          <TabPanel><UsersTab customers={customers.items} guarded={guarded} viewerEmail={viewerEmail} /></TabPanel>
          <TabPanel><ProjectMembers projects={projects.items} /></TabPanel>
          <TabPanel><CustomerMapping customers={customers.items} projects={projects.items} /></TabPanel>
        </TabPanels>
      </Tabs>
      {dialog}
    </>
  );
}
