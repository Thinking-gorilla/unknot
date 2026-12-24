"use client";

import { SkeletonText, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { useReauth } from "@/components/reauth";
import type { Customer } from "./customers-tab";
import type { Form } from "./forms-tab";
import type { GitHubReturn } from "./github-tab";
import { useList } from "./settings-kit";

// 탭은 열 때 그 코드만 받는다(탭 17개를 한 번에 싣지 않는다). 받는 동안은 자리만 잡아 둔다.
// 옵션은 줄마다 객체로 적어야 한다(변수로 넘기면 빌드가 실패한다).
const Waiting = () => <SkeletonText paragraph lineCount={4} />;
const CustomersTab = dynamic(() => import("./customers-tab").then((m) => m.CustomersTab), { loading: Waiting });
const RequestConfigTab = dynamic(() => import("./request-config-tab").then((m) => m.RequestConfigTab), { loading: Waiting });
const FormsTab = dynamic(() => import("./forms-tab").then((m) => m.FormsTab), { loading: Waiting });
const MailboxesTab = dynamic(() => import("./mailboxes-tab").then((m) => m.MailboxesTab), { loading: Waiting });
const ProjectsTab = dynamic(() => import("./projects-tab").then((m) => m.ProjectsTab), { loading: Waiting });
const TeamsTab = dynamic(() => import("./teams-tab").then((m) => m.TeamsTab), { loading: Waiting });
const RulesTab = dynamic(() => import("./rules-tab").then((m) => m.RulesTab), { loading: Waiting });
const CalendarsTab = dynamic(() => import("./sla-tabs").then((m) => m.CalendarsTab), { loading: Waiting });
const SlaPoliciesTab = dynamic(() => import("./sla-tabs").then((m) => m.SlaPoliciesTab), { loading: Waiting });
const PoliciesTab = dynamic(() => import("./policies-tab").then((m) => m.PoliciesTab), { loading: Waiting });
const ServicesTab = dynamic(() => import("./services-tab").then((m) => m.ServicesTab), { loading: Waiting });
const IntegrationsTab = dynamic(() => import("./integrations-tab").then((m) => m.IntegrationsTab), { loading: Waiting });
const ChannelsTab = dynamic(() => import("./channels-tab").then((m) => m.ChannelsTab), { loading: Waiting });
const MonitoringTab = dynamic(() => import("./monitoring-tab").then((m) => m.MonitoringTab), { loading: Waiting });
const GitHubTab = dynamic(() => import("./github-tab").then((m) => m.GitHubTab), { loading: Waiting });
const OrganizationTab = dynamic(() => import("./organization-tab").then((m) => m.OrganizationTab), { loading: Waiting });
const OpsAutomationSettings = dynamic(() => import("@/components/ops-automation-settings").then((m) => m.OpsAutomationSettings), { loading: Waiting });

export type { GitHubReturn };

export function Settings({ tab, githubReturn }: { tab?: string; githubReturn?: GitHubReturn } = {}) {
  const { guarded, dialog } = useReauth();
  const customers = useList<Customer>("/admin/customers?limit=100");
  const forms = useList<Form>("/admin/request-forms");
  const active = customers.items.filter((customer) => customer.isActive);
  const [open, setOpen] = useState(tab ?? "");
  // 주소의 tab 값, 탭 이름, 내용을 한 줄에 둔다(순서가 어긋나지 않는다).
  const tabs: { key: string; label: string; panel: ReactNode }[] = [
    { key: "customers", label: "고객사", panel: <CustomersTab onChange={() => void customers.reload()} /> },
    { key: "request-config", label: "요청 양식", panel: <RequestConfigTab /> },
    { key: "forms", label: "공개 양식", panel: <FormsTab customers={active} onChange={() => void forms.reload()} /> },
    { key: "mailboxes", label: "수신 메일함", panel: <MailboxesTab customers={active} guarded={guarded} /> },
    { key: "projects", label: "프로젝트·위젯", panel: <ProjectsTab forms={forms.items} /> },
    { key: "teams", label: "팀", panel: <TeamsTab /> },
    { key: "rules", label: "기본 배정", panel: <RulesTab /> },
    { key: "calendars", label: "영업 캘린더", panel: <CalendarsTab /> },
    { key: "sla", label: "고객 SLA 정책", panel: <SlaPoliciesTab customers={active} /> },
    { key: "policies", label: "처리 정책", panel: <PoliciesTab customers={active} /> },
    { key: "services", label: "외부 서비스", panel: <ServicesTab guarded={guarded} onOpenGithub={() => setOpen("github")} /> },
    { key: "integrations", label: "연동", panel: <IntegrationsTab customers={active} guarded={guarded} /> },
    { key: "channels", label: "알림 채널", panel: <ChannelsTab guarded={guarded} /> },
    { key: "monitoring", label: "모니터링 소스", panel: <MonitoringTab customers={active} guarded={guarded} /> },
    { key: "github", label: "GitHub", panel: <GitHubTab guarded={guarded} returned={githubReturn} onOpenServices={() => setOpen("services")} /> },
    { key: "organization", label: "조직", panel: <OrganizationTab guarded={guarded} /> },
    { key: "automation", label: "자동화", panel: <OpsAutomationSettings /> },
  ];
  // 열려 있는 탭만 그린다. 탭을 열 때마다 목록을 새로 읽는다.
  const selected = Math.max(0, tabs.findIndex((item) => item.key === open));
  return (
    <>
      <Tabs selectedIndex={selected} onChange={({ selectedIndex }) => setOpen(tabs[selectedIndex]!.key)}>
        <TabList aria-label="운영 설정" contained>
          {tabs.map((item) => (
            <Tab key={item.key}>{item.label}</Tab>
          ))}
        </TabList>
        <TabPanels>
          {tabs.map((item, index) => (
            <TabPanel key={item.key}>{selected === index ? item.panel : null}</TabPanel>
          ))}
        </TabPanels>
      </Tabs>
      {dialog}
    </>
  );
}
