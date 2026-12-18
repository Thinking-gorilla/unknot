"use client";

import { ScrollableRegion } from "@/components/scrollable-region";
import { OpsAutomationSettings } from "@/components/ops-automation-settings";

import {
  Button, Checkbox, CodeSnippet, InlineNotification, Modal, Select, SelectItem, Stack, Tab, TabList, TabPanel, TabPanels, Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow, Tabs, Tag, TextArea, TextInput, Toggle,
} from "@carbon/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useReauth } from "@/components/reauth";
import { GithubAccounts } from "./github-accounts";
import { ChannelsTab } from "./channels-tab";
import { MailboxesTab } from "./mailboxes-tab";
import { MonitoringTab } from "./monitoring-tab";
import { PoliciesTab } from "./policies-tab";
import { RequestConfigTab } from "./request-config-tab";
import { CalendarsTab, SlaPoliciesTab } from "./sla-tabs";
import { Empty, Toolbar, timeZones, useAction, useList, type Guard, type Named } from "./settings-kit";
import { api, ApiFailure, CONFLICT_TEXT, dateTime, failureText, fieldText, isConflict, MAIL_KIND_NAMES, ROLE_NAMES, TYPE_NAMES } from "@/lib/api";

// ── 사용자와 초대 ───────────────────────────────────────────────

type User = { id: string; email: string | null; name: string; role: string; isServiceAccount: boolean; customer: Named | null; allCustomers: boolean; customerAccess: Named[]; status: string; lastLoginAt: string | null };
type Invitation = { id: string; email: string; role: string; customer: Named | null; state: string; expiresAt: string; mail: { status: string; attempts: number } | null };
const INVITE_STATE: Record<string, [string, "blue" | "green" | "gray" | "red"]> = { pending: ["대기", "blue"], accepted: ["수락", "green"], expired: ["만료", "gray"], revoked: ["취소", "red"] };
const MAIL_STATE: Record<string, string> = { queued: "보내는 중", sent: "보냄", failed: "실패" };

function UsersTab({ customers, guarded }: { customers: Named[]; guarded: Guard }) {
  const users = useList<User>("/admin/users?limit=100");
  const invitations = useList<Invitation>("/admin/invitations?limit=100");
  const { run, banner } = useAction();
  const [invite, setInvite] = useState<{ email: string; role: string; customerId: string } | null>(null);
  const [edit, setEdit] = useState<User | null>(null);
  const [scope, setScope] = useState<{ allCustomers: boolean; ids: string[] }>({ allCustomers: false, ids: [] });
  const people = users.items.filter((user) => !user.isServiceAccount);
  const customerRole = (role: string) => role === "customer" || role === "customer_admin";

  async function sendInvite() {
    if (!invite) return;
    const ok = await run(
      () => api("POST", "/admin/invitations", { body: { email: invite.email, role: invite.role, ...(customerRole(invite.role) ? { customerId: invite.customerId || customers[0]?.id } : {}) } }),
      "초대 메일을 보냈습니다. 링크는 72시간 동안 유효합니다.",
    );
    if (ok) {
      setInvite(null);
      void invitations.reload();
    }
  }
  async function saveScope() {
    if (!edit) return;
    const ok = await run(async () => {
      if (scope.allCustomers !== edit.allCustomers) await guarded(() => api("PATCH", `/admin/users/${edit.id}`, { body: { allCustomers: scope.allCustomers } }));
      if (!scope.allCustomers) await guarded(() => api("PUT", `/admin/users/${edit.id}/customer-access`, { body: { customerIds: scope.ids } }));
    }, "조회 범위를 바꿨습니다. 그 계정의 세션과 토큰은 끝났습니다.");
    if (ok) {
      setEdit(null);
      void users.reload();
    }
  }

  return (
    <>
      {banner}
      <Toolbar>
        <Button size="md" onClick={() => setInvite({ email: "", role: "customer", customerId: customers[0]?.id ?? "" })}>
          초대하기
        </Button>
      </Toolbar>
      <Table size="md" aria-label="사용자">
        <TableHead>
          <TableRow>
            <TableHeader>이름</TableHeader>
            <TableHeader>역할</TableHeader>
            <TableHeader>소속·범위</TableHeader>
            <TableHeader>상태</TableHeader>
            <TableHeader>마지막 로그인</TableHeader>
            <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {people.map((user) => (
            <TableRow key={user.id}>
              <TableCell>
                {user.name}
                <div className="text-xs text-(--cds-text-helper)">{user.email}</div>
              </TableCell>
              <TableCell>{ROLE_NAMES[user.role]}</TableCell>
              <TableCell>
                {user.customer?.name ?? (user.role === "admin" || user.allCustomers ? "모든 고객사" : user.role === "agent" ? user.customerAccess.map((c) => c.name).join(", ") || "지정한 고객사 없음" : "—")}
              </TableCell>
              <TableCell>
                <Tag type={user.status === "active" ? "green" : "gray"} size="sm">
                  {user.status === "active" ? "활성" : "비활성"}
                </Tag>
              </TableCell>
              <TableCell className="whitespace-nowrap">{dateTime(user.lastLoginAt)}</TableCell>
              <TableCell className="whitespace-nowrap">
                {user.role === "agent" ? (
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setEdit(user);
                      setScope({ allCustomers: user.allCustomers, ids: user.customerAccess.map((c) => c.id) });
                    }}
                  >
                    범위
                  </Button>
                ) : null}
                <Button
                  kind="ghost"
                  size="sm"
                  onClick={async () => {
                    const next = user.status === "active" ? "inactive" : "active";
                    if (await run(() => api("PATCH", `/admin/users/${user.id}`, { body: { status: next } }), next === "inactive" ? "비활성으로 바꿨습니다. 세션과 토큰이 끝났습니다." : "다시 활성으로 바꿨습니다.")) void users.reload();
                  }}
                >
                  {user.status === "active" ? "비활성" : "활성"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <h2 className="mb-2 mt-10 text-lg font-semibold">초대</h2>
      {invitations.items.length === 0 ? <Empty text="보낸 초대가 없습니다." /> : null}
      {invitations.items.length ? (
        <Table size="md" aria-label="초대">
          <TableHead>
            <TableRow>
              <TableHeader>이메일</TableHeader>
              <TableHeader>역할</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>메일</TableHeader>
              <TableHeader>만료</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {invitations.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{row.email}</TableCell>
                <TableCell>
                  {ROLE_NAMES[row.role]}
                  {row.customer ? ` · ${row.customer.name}` : ""}
                </TableCell>
                <TableCell>
                  <Tag type={INVITE_STATE[row.state][1]} size="sm">
                    {INVITE_STATE[row.state][0]}
                  </Tag>
                </TableCell>
                <TableCell>{row.mail ? MAIL_STATE[row.mail.status] : "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(row.expiresAt)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {row.state === "pending" || row.state === "expired" ? (
                    <>
                      <Button kind="ghost" size="sm" onClick={async () => (await run(() => api("POST", `/admin/invitations/${row.id}/resend`), "새 링크를 보냈습니다. 이전 링크는 쓸 수 없습니다.")) && void invitations.reload()}>
                        다시 보내기
                      </Button>
                      <Button kind="ghost" size="sm" onClick={async () => (await run(() => api("POST", `/admin/invitations/${row.id}/revoke`), "초대를 취소했습니다.")) && void invitations.reload()}>
                        취소
                      </Button>
                    </>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal open={!!invite} modalHeading="초대하기" primaryButtonText="초대 메일 보내기" secondaryButtonText="취소" primaryButtonDisabled={!invite?.email} onRequestClose={() => setInvite(null)} onRequestSubmit={() => void sendInvite()}>
        {invite ? (
          <Stack gap={5}>
            <TextInput id="invite-email" type="email" labelText="이메일" helperText="이 주소로만 계정을 만들 수 있습니다." value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} />
            <Select id="invite-role" labelText="역할" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
              {Object.entries(ROLE_NAMES).map(([code, name]) => (
                <SelectItem key={code} value={code} text={name} />
              ))}
            </Select>
            {customerRole(invite.role) ? (
              <Select id="invite-customer" labelText="고객사" value={invite.customerId || customers[0]?.id} onChange={(e) => setInvite({ ...invite, customerId: e.target.value })}>
                {customers.map((customer) => (
                  <SelectItem key={customer.id} value={customer.id} text={customer.name} />
                ))}
              </Select>
            ) : null}
          </Stack>
        ) : null}
      </Modal>
      <Modal open={!!edit} modalHeading={`${edit?.name ?? ""}의 조회 범위`} primaryButtonText="저장" secondaryButtonText="취소" onRequestClose={() => setEdit(null)} onRequestSubmit={() => void saveScope()}>
        <Stack gap={5}>
          <p className="text-sm">담당자는 지정한 고객사의 티켓과 고객사 없는 티켓을 봅니다. 저장하면 이 계정의 세션과 토큰이 끝납니다.</p>
          <Toggle id="scope-all" labelText="모든 고객사" labelA="지정한 고객사만" labelB="모든 고객사" toggled={scope.allCustomers} onToggle={(checked) => setScope({ ...scope, allCustomers: checked })} />
          {scope.allCustomers ? null : (
            <fieldset>
              <legend className="cds--label">볼 수 있는 고객사</legend>
              {customers.map((customer) => (
                <Checkbox
                  key={customer.id}
                  id={`scope-${customer.id}`}
                  labelText={customer.name}
                  checked={scope.ids.includes(customer.id)}
                  onChange={(_e, { checked }) => setScope({ ...scope, ids: checked ? [...scope.ids, customer.id] : scope.ids.filter((id) => id !== customer.id) })}
                />
              ))}
            </fieldset>
          )}
        </Stack>
      </Modal>
    </>
  );
}

// ── 고객사 ──────────────────────────────────────────────────────

type Customer = Named & { isActive: boolean; userCount: number; waitingCloseDays: number | null };

function CustomersTab({ onChange }: { onChange(): void }) {
  const list = useList<Customer>("/admin/customers?limit=100");
  const { run, banner } = useAction();
  const [name, setName] = useState("");
  const [edit, setEdit] = useState<{ customer: Customer; name: string; days: string } | null>(null);
  const [orgDays, setOrgDays] = useState<number | null>(null);
  useEffect(() => {
    api<Organization>("GET", "/admin/organization").then((org) => setOrgDays(org.waitingCloseDays), () => undefined);
  }, []);
  const after = () => {
    void list.reload();
    onChange();
  };
  const days = edit?.days.trim() ?? "";
  const daysOk = days === "" || (/^\d+$/.test(days) && Number(days) >= 2 && Number(days) <= 90);
  return (
    <>
      {banner}
      <Toolbar>
        <div className="w-72">
          <TextInput id="customer-name" labelText="새 고객사 이름" size="md" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim()}
          onClick={async () => {
            if (await run(() => api("POST", "/admin/customers", { body: { name } }), "고객사를 만들었습니다.")) {
              setName("");
              after();
            }
          }}
        >
          추가
        </Button>
      </Toolbar>
      {list.items.length === 0 ? <Empty text="고객사가 없습니다. 고객을 초대하려면 먼저 고객사를 만드세요." /> : null}
      {list.items.length ? (
        <Table size="md" aria-label="고객사">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>계정 수</TableHeader>
              <TableHeader>무응답 종료</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((customer) => (
              <TableRow key={customer.id}>
                <TableCell>{customer.name}</TableCell>
                <TableCell>{customer.userCount}</TableCell>
                <TableCell>{customer.waitingCloseDays ? `${customer.waitingCloseDays}일` : `조직 기본${orgDays ? ` (${orgDays}일)` : ""}`}</TableCell>
                <TableCell>
                  <Tag type={customer.isActive ? "green" : "gray"} size="sm">
                    {customer.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button kind="ghost" size="sm" onClick={() => setEdit({ customer, name: customer.name, days: customer.waitingCloseDays ? String(customer.waitingCloseDays) : "" })}>
                    편집
                  </Button>
                  <Button kind="ghost" size="sm" onClick={async () => (await run(() => api("PATCH", `/admin/customers/${customer.id}`, { body: { isActive: !customer.isActive } }), customer.isActive ? "비활성으로 바꿨습니다. 새 접수를 받지 않습니다." : "다시 활성으로 바꿨습니다.")) && after()}>
                    {customer.isActive ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!edit}
        modalHeading={`${edit?.customer.name ?? ""} 편집`}
        primaryButtonText="저장"
        secondaryButtonText="취소"
        primaryButtonDisabled={!edit?.name.trim() || !daysOk}
        onRequestClose={() => setEdit(null)}
        onRequestSubmit={async () => {
          if (!edit) return;
          const body: Record<string, unknown> = {};
          if (edit.name.trim() !== edit.customer.name) body.name = edit.name.trim();
          const next = days === "" ? null : Number(days);
          if (next !== edit.customer.waitingCloseDays) body.waitingCloseDays = next;
          if (await run(() => api("PATCH", `/admin/customers/${edit.customer.id}`, { body }), "고객사를 저장했습니다.")) {
            setEdit(null);
            after();
          }
        }}
      >
        {edit ? (
          <Stack gap={5}>
            <TextInput id="customer-edit-name" labelText="이름" maxLength={100} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            <TextInput
              id="customer-edit-days"
              labelText="무응답 종료일 (선택)"
              helperText={`답변 대기에서 요청자가 이 일수 동안 답하지 않으면 종료합니다. 2 ~ 90일. 비우면 조직 기본값${orgDays ? `(${orgDays}일)` : ""}을 씁니다. 다시 알림은 조직 설정을 따릅니다.`}
              inputMode="numeric"
              value={edit.days}
              invalid={!daysOk}
              invalidText="2에서 90 사이의 일수를 적거나 비워 두세요."
              onChange={(e) => setEdit({ ...edit, days: e.target.value.replace(/\D/g, "") })}
            />
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}

// ── 공개 양식 ───────────────────────────────────────────────────

type Form = { id: string; slug: string; name: string; customer: Named | null; fixedType: string | null; isActive: boolean; version: number; url: string };

function FormsTab({ customers, onChange }: { customers: Named[]; onChange(): void }) {
  const list = useList<Form>("/admin/request-forms");
  const { run, banner } = useAction();
  const [draft, setDraft] = useState<{ slug: string; name: string; customerId: string; fixedType: string } | null>(null);
  return (
    <>
      {banner}
      <Toolbar>
        <Button size="md" onClick={() => setDraft({ slug: "", name: "", customerId: "", fixedType: "" })}>
          양식 만들기
        </Button>
      </Toolbar>
      {list.items.length === 0 ? <Empty text="공개 양식이 없습니다. 양식을 만들면 로그인 없이 접수할 수 있는 주소가 생깁니다." /> : null}
      {list.items.length ? (
        <Table size="md" aria-label="공개 양식">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>접수 범위</TableHeader>
              <TableHeader>유형</TableHeader>
              <TableHeader>주소</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((form) => (
              <TableRow key={form.id}>
                <TableCell>{form.name}</TableCell>
                <TableCell>{form.customer?.name ?? "고객사 없음"}</TableCell>
                <TableCell>{form.fixedType ? TYPE_NAMES[form.fixedType] : "방문자가 선택"}</TableCell>
                <TableCell>
                  <a className="cds--link" href={form.url} target="_blank" rel="noreferrer">
                    /request/{form.slug}
                  </a>
                </TableCell>
                <TableCell>
                  <Tag type={form.isActive ? "green" : "gray"} size="sm">
                    {form.isActive ? "받는 중" : "닫힘"}
                  </Tag>
                </TableCell>
                <TableCell>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={async () => {
                      if (await run(() => api("PATCH", `/admin/request-forms/${form.id}`, { body: { expectedVersion: form.version, isActive: !form.isActive } }), form.isActive ? "양식을 닫았습니다." : "양식을 열었습니다.")) {
                        void list.reload();
                        onChange();
                      }
                    }}
                  >
                    {form.isActive ? "닫기" : "열기"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!draft}
        modalHeading="양식 만들기"
        primaryButtonText="만들기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!draft?.slug || !draft?.name}
        onRequestClose={() => setDraft(null)}
        onRequestSubmit={async () => {
          if (!draft) return;
          const ok = await run(() => api("POST", "/admin/request-forms", { body: { slug: draft.slug, name: draft.name, customerId: draft.customerId || null, fixedType: draft.fixedType || null } }), "양식을 만들었습니다.");
          if (ok) {
            setDraft(null);
            void list.reload();
            onChange();
          }
        }}
      >
        {draft ? (
          <Stack gap={5}>
            <TextInput id="form-name" labelText="이름" helperText="방문자에게 보이는 제목입니다." maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <TextInput id="form-slug" labelText="주소" helperText="영문 소문자, 숫자, 하이픈 3 ~ 50자. 만든 뒤에는 바꿀 수 없습니다." value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value.toLowerCase() })} />
            <Select id="form-customer" labelText="접수 범위" helperText="고객사를 고르면 이 양식의 접수가 그 고객사의 티켓이 됩니다. 위젯에는 고객사가 있는 양식만 연결할 수 있습니다." value={draft.customerId} onChange={(e) => setDraft({ ...draft, customerId: e.target.value })}>
              <SelectItem value="" text="고객사 없음" />
              {customers.map((customer) => (
                <SelectItem key={customer.id} value={customer.id} text={customer.name} />
              ))}
            </Select>
            <Select id="form-type" labelText="유형" value={draft.fixedType} onChange={(e) => setDraft({ ...draft, fixedType: e.target.value })}>
              <SelectItem value="" text="방문자가 선택" />
              {Object.entries(TYPE_NAMES).map(([code, name]) => (
                <SelectItem key={code} value={code} text={`${name}만 받기`} />
              ))}
            </Select>
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}

// ── 프로젝트와 위젯 ─────────────────────────────────────────────

type Project = Named & { isActive: boolean; hasWidget: boolean };
type Widget = { projectId: string; formId: string | null; publicKey: string | null; isActive: boolean; allowedOrigins: string[]; version: number; installSnippet: string | null };

function ProjectsTab({ forms }: { forms: Form[] }) {
  const router = useRouter();
  const list = useList<Project>("/admin/projects");
  const { run, banner } = useAction();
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
      {banner}
      <Toolbar>
        <div className="w-72">
          <TextInput id="project-name" labelText="새 프로젝트 이름" size="md" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim()}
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
      {list.items.length === 0 ? <Empty text="프로젝트가 없습니다. 고객사 사이트에 접수 위젯을 달려면 프로젝트를 먼저 만드세요." /> : null}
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
                  <Button kind="ghost" size="sm" onClick={() => void open(project)}>
                    위젯 설정
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal open={!!widget} size="md" modalHeading={`${widget?.projectName ?? ""} 위젯`} primaryButtonText="저장" secondaryButtonText="닫기" primaryButtonDisabled={widget?.version === 0 && !widget.pickedForm} onRequestClose={() => setWidget(null)} onRequestSubmit={() => void save()}>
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

// ── 연동: 서비스 계정과 토큰 ────────────────────────────────────

type ApiToken = { id: string; name: string; tokenPrefix: string; user: Named & { isServiceAccount: boolean }; scopes: string[]; allowMcp: boolean; state: string; expiresAt: string; lastUsedAt: string | null; lastUsedVia: string | null };
const TOKEN_STATE: Record<string, [string, "green" | "gray" | "red"]> = { active: ["사용 중", "green"], expired: ["만료", "gray"], revoked: ["폐기", "red"] };
const SCOPE_NAMES: Record<string, string> = { "tickets:read": "티켓 읽기", "tickets:write": "티켓 접수" };

function IntegrationsTab({ customers, guarded }: { customers: Named[]; guarded: Guard }) {
  const accounts = useList<User>("/admin/service-accounts");
  const tokens = useList<ApiToken>("/admin/api-tokens?limit=100");
  const { run, banner } = useAction();
  const [account, setAccount] = useState<{ name: string; role: string; customerId: string } | null>(null);
  const [issue, setIssue] = useState<{ user: User; name: string; scopes: string[]; days: string; allowMcp: boolean } | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const customerRole = (role: string) => role === "customer" || role === "customer_admin";

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        외부 서비스와 LLM은 토큰으로 unknot을 씁니다. 서비스 계정은 로그인하지 않는 계정이고, 토큰은 그 계정이 볼 수 있는 것만 봅니다. 해결·종료, 관리 기능은 토큰으로 할 수 없습니다.{" "}
        <a className="cds--link" href="/api/v1/docs" target="_blank" rel="noreferrer">
          API 문서
        </a>
      </p>
      {created ? (
        <div className="mb-6">
          <InlineNotification kind="success" lowContrast hideCloseButton title="토큰을 만들었습니다." subtitle="이 값은 지금 한 번만 보여 줍니다. 바로 복사해 전달하세요." />
          <CodeSnippet type="single" feedback="복사했습니다">
            {created}
          </CodeSnippet>
          <Button className="mt-2" kind="tertiary" size="sm" onClick={() => setCreated(null)}>
            보관했습니다
          </Button>
        </div>
      ) : null}
      <Toolbar>
        <Button size="md" onClick={() => setAccount({ name: "", role: "customer_admin", customerId: customers[0]?.id ?? "" })}>
          서비스 계정 만들기
        </Button>
      </Toolbar>
      {accounts.items.length === 0 ? <Empty text="서비스 계정이 없습니다." /> : null}
      {accounts.items.length ? (
        <Table size="md" aria-label="서비스 계정">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>역할</TableHeader>
              <TableHeader>범위</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {accounts.items.map((user) => (
              <TableRow key={user.id}>
                <TableCell>{user.name}</TableCell>
                <TableCell>{ROLE_NAMES[user.role]}</TableCell>
                <TableCell>{user.customer?.name ?? (user.allCustomers ? "모든 고객사" : "고객사 없는 티켓")}</TableCell>
                <TableCell>
                  <Tag type={user.status === "active" ? "green" : "gray"} size="sm">
                    {user.status === "active" ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {user.status === "active" ? (
                    <Button kind="ghost" size="sm" onClick={() => setIssue({ user, name: "", scopes: ["tickets:read"], days: "90", allowMcp: true })}>
                      토큰 발급
                    </Button>
                  ) : null}
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={async () => {
                      const next = user.status === "active" ? "inactive" : "active";
                      if (await run(() => api("PATCH", `/admin/users/${user.id}`, { body: { status: next } }), next === "inactive" ? "비활성으로 바꿨습니다. 토큰이 모두 폐기됐습니다." : "다시 활성으로 바꿨습니다.")) {
                        void accounts.reload();
                        void tokens.reload();
                      }
                    }}
                  >
                    {user.status === "active" ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <h2 className="mb-2 mt-10 text-lg font-semibold">토큰</h2>
      {tokens.items.length === 0 ? <Empty text="발급한 토큰이 없습니다." /> : null}
      {tokens.items.length ? (
        <Table size="md" aria-label="토큰">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>계정</TableHeader>
              <TableHeader>범위</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader>만료</TableHeader>
              <TableHeader>마지막 사용</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {tokens.items.map((token) => (
              <TableRow key={token.id}>
                <TableCell>
                  {token.name}
                  <div className="font-mono text-xs text-(--cds-text-helper)">{token.tokenPrefix}…</div>
                </TableCell>
                <TableCell>
                  {token.user.name}
                  {token.user.isServiceAccount ? "" : " (개인)"}
                </TableCell>
                <TableCell>
                  {token.scopes.map((scope) => SCOPE_NAMES[scope] ?? scope).join(", ")}
                  {token.allowMcp ? " · MCP" : ""}
                </TableCell>
                <TableCell>
                  <Tag type={TOKEN_STATE[token.state][1]} size="sm">
                    {TOKEN_STATE[token.state][0]}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">{dateTime(token.expiresAt)}</TableCell>
                <TableCell className="whitespace-nowrap">{token.lastUsedAt ? `${dateTime(token.lastUsedAt)} · ${token.lastUsedVia?.toUpperCase()}` : "—"}</TableCell>
                <TableCell>
                  {token.state === "active" ? (
                    <Button kind="ghost" size="sm" onClick={async () => (await run(() => api("POST", `/admin/api-tokens/${token.id}/revoke`), "토큰을 폐기했습니다.")) && void tokens.reload()}>
                      폐기
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <Modal
        open={!!account}
        modalHeading="서비스 계정 만들기"
        primaryButtonText="만들기"
        secondaryButtonText="취소"
        primaryButtonDisabled={!account?.name.trim()}
        onRequestClose={() => setAccount(null)}
        onRequestSubmit={async () => {
          if (!account) return;
          const body = { name: account.name, role: account.role, ...(customerRole(account.role) ? { customerId: account.customerId || customers[0]?.id } : account.role === "agent" ? { allCustomers: true } : {}) };
          if (await run(() => guarded(() => api("POST", "/admin/service-accounts", { body })), "서비스 계정을 만들었습니다. 토큰을 발급하세요.")) void accounts.reload();
          setAccount(null);
        }}
      >
        {account ? (
          <Stack gap={5}>
            <TextInput id="sa-name" labelText="이름" helperText="어느 시스템이 쓰는 계정인지 적으세요." maxLength={50} value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} />
            <Select id="sa-role" labelText="역할" helperText="고객사 시스템에는 고객사 관리자(그 고객사 전체) 또는 고객(자기 접수만)을 줍니다." value={account.role} onChange={(e) => setAccount({ ...account, role: e.target.value })}>
              {["customer_admin", "customer", "agent", "member"].map((code) => (
                <SelectItem key={code} value={code} text={code === "agent" ? "담당자 (모든 고객사)" : ROLE_NAMES[code]} />
              ))}
            </Select>
            {customerRole(account.role) ? (
              <Select id="sa-customer" labelText="고객사" value={account.customerId || customers[0]?.id} onChange={(e) => setAccount({ ...account, customerId: e.target.value })}>
                {customers.map((customer) => (
                  <SelectItem key={customer.id} value={customer.id} text={customer.name} />
                ))}
              </Select>
            ) : null}
          </Stack>
        ) : null}
      </Modal>
      <Modal
        open={!!issue}
        modalHeading={`${issue?.user.name ?? ""} 토큰 발급`}
        primaryButtonText="발급"
        secondaryButtonText="취소"
        primaryButtonDisabled={!issue?.name.trim() || !issue?.scopes.length}
        onRequestClose={() => setIssue(null)}
        onRequestSubmit={async () => {
          if (!issue) return;
          const expiresAt = new Date(Date.now() + Math.min(365, Math.max(1, Number(issue.days) || 90)) * 24 * 3600_000).toISOString();
          await run(async () => {
            const reply = await guarded(() => api<{ token: string }>("POST", `/admin/service-accounts/${issue.user.id}/tokens`, { body: { name: issue.name, scopes: issue.scopes, expiresAt, allowMcp: issue.allowMcp } }));
            setCreated(reply.token);
            void tokens.reload();
          });
          setIssue(null);
        }}
      >
        {issue ? (
          <Stack gap={5}>
            <TextInput id="tk-name" labelText="이름" maxLength={50} value={issue.name} onChange={(e) => setIssue({ ...issue, name: e.target.value })} />
            <fieldset>
              <legend className="cds--label">허용 범위</legend>
              {Object.entries(SCOPE_NAMES).map(([scope, label]) => (
                <Checkbox key={scope} id={`tk-${scope}`} labelText={label} checked={issue.scopes.includes(scope)} onChange={(_e, { checked }) => setIssue({ ...issue, scopes: checked ? [...issue.scopes, scope] : issue.scopes.filter((value) => value !== scope) })} />
              ))}
            </fieldset>
            <TextInput id="tk-days" labelText="유효 기간(일)" helperText="1 ~ 365일" inputMode="numeric" value={issue.days} onChange={(e) => setIssue({ ...issue, days: e.target.value })} />
            <Toggle id="tk-mcp" labelText="MCP 연결 허용" labelA="HTTP API만" labelB="MCP도 허용" toggled={issue.allowMcp} onToggle={(checked) => setIssue({ ...issue, allowMcp: checked })} />
          </Stack>
        ) : null}
      </Modal>
    </>
  );
}

// ── 팀 ──────────────────────────────────────────────────────────

type Team = Named & { isActive: boolean; members: Named[] };

/** 팀을 바꿀 수 있는 직원(관리자·담당자, 서비스 계정 제외). */
function useStaffUsers() {
  const users = useList<User>("/admin/users?limit=100");
  return users.items.filter((user) => !user.isServiceAccount && (user.role === "admin" || user.role === "agent"));
}

function TeamsTab() {
  const list = useList<Team>("/admin/teams");
  const staff = useStaffUsers();
  const { run, banner } = useAction();
  const [name, setName] = useState("");
  const [rename, setRename] = useState<{ team: Team; name: string } | null>(null);
  const [members, setMembers] = useState<{ team: Team; ids: string[] } | null>(null);
  // 지금 구성원은 비활성이 되었어도 목록에 남겨 뺄 수 있게 한다.
  const choices = members ? [...staff.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.name, role: u.role })), ...members.team.members.filter((m) => !staff.some((u) => u.id === m.id && u.status === "active")).map((m) => ({ ...m, role: "" }))] : [];
  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">팀은 티켓을 나눠 맡는 단위입니다. 담당자는 팀 구성원 중에서 고릅니다. 팀을 비활성으로 바꿔도 이미 그 팀에 있는 티켓은 그대로 두고, 새 배정에서만 고를 수 없습니다.</p>
      <Toolbar>
        <div className="w-72">
          <TextInput id="team-name" labelText="새 팀 이름" size="md" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim()}
          onClick={async () => {
            if (await run(() => api("POST", "/admin/teams", { body: { name: name.trim() } }), "팀을 만들었습니다. 구성원을 정하세요.")) {
              setName("");
              void list.reload();
            }
          }}
        >
          추가
        </Button>
      </Toolbar>
      {list.items.length === 0 ? <Empty text="팀이 없습니다. 팀을 만들면 기본 배정 규칙과 티켓 배정에서 고를 수 있습니다." /> : null}
      {list.items.length ? (
        <Table size="md" aria-label="팀">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>구성원</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((team) => (
              <TableRow key={team.id}>
                <TableCell>{team.name}</TableCell>
                <TableCell>{team.members.map((m) => m.name).join(", ") || <span className="text-(--cds-text-helper)">없음</span>}</TableCell>
                <TableCell>
                  <Tag type={team.isActive ? "green" : "gray"} size="sm">
                    {team.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button kind="ghost" size="sm" onClick={() => setMembers({ team, ids: team.members.map((m) => m.id) })}>
                    구성원
                  </Button>
                  <Button kind="ghost" size="sm" onClick={() => setRename({ team, name: team.name })}>
                    이름 바꾸기
                  </Button>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={async () => (await run(() => api("PATCH", `/admin/teams/${team.id}`, { body: { isActive: !team.isActive } }), team.isActive ? "비활성으로 바꿨습니다. 새 배정에서 고를 수 없습니다." : "다시 활성으로 바꿨습니다.")) && void list.reload()}
                  >
                    {team.isActive ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!rename}
        modalHeading="팀 이름 바꾸기"
        primaryButtonText="저장"
        secondaryButtonText="취소"
        primaryButtonDisabled={!rename?.name.trim()}
        onRequestClose={() => setRename(null)}
        onRequestSubmit={async () => {
          if (!rename) return;
          if (await run(() => api("PATCH", `/admin/teams/${rename.team.id}`, { body: { name: rename.name.trim() } }), "팀 이름을 바꿨습니다.")) {
            setRename(null);
            void list.reload();
          }
        }}
      >
        {rename ? <TextInput id="team-rename" labelText="이름" maxLength={50} value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} /> : null}
      </Modal>
      <Modal
        open={!!members}
        modalHeading={`${members?.team.name ?? ""} 구성원`}
        primaryButtonText="저장"
        secondaryButtonText="취소"
        onRequestClose={() => setMembers(null)}
        onRequestSubmit={async () => {
          if (!members) return;
          if (await run(() => api("PUT", `/admin/teams/${members.team.id}/members`, { body: { userIds: members.ids } }), "구성원을 저장했습니다.")) {
            setMembers(null);
            void list.reload();
          }
        }}
      >
        {members ? (
          <fieldset>
            <legend className="cds--label">관리자와 담당자 중에서 고릅니다.</legend>
            {choices.map((person) => (
              <Checkbox
                key={person.id}
                id={`team-member-${person.id}`}
                labelText={person.role ? `${person.name} · ${ROLE_NAMES[person.role]}` : `${person.name} (비활성)`}
                checked={members.ids.includes(person.id)}
                onChange={(_e, { checked }) => setMembers({ ...members, ids: checked ? [...members.ids, person.id] : members.ids.filter((id) => id !== person.id) })}
              />
            ))}
          </fieldset>
        ) : null}
      </Modal>
    </>
  );
}

// ── 기본 배정 ───────────────────────────────────────────────────

type Rule = { id: string; project: Named | null; ticketType: string | null; team: Named & { isActive: boolean }; assignee: Named | null };
type RuleRow = { key: string; projectId: string; ticketType: string; teamId: string; assigneeId: string };

function RulesTab() {
  const teams = useList<Team>("/admin/teams");
  const projects = useList<Project>("/admin/projects");
  const { run, banner } = useAction();
  const [rows, setRows] = useState<RuleRow[] | null>(null);
  const [saved, setSaved] = useState("");
  const toRows = (items: Rule[]) => items.map((rule) => ({ key: rule.id, projectId: rule.project?.id ?? "", ticketType: rule.ticketType ?? "", teamId: rule.team.id, assigneeId: rule.assignee?.id ?? "" }));
  useEffect(() => {
    api<{ items: Rule[] }>("GET", "/admin/assignment-rules").then(
      (page) => {
        const next = toRows(page.items);
        setRows(next);
        setSaved(JSON.stringify(next));
      },
      () => setRows([]),
    );
  }, []);
  if (!rows) return null;
  const set = (key: string, patch: Partial<RuleRow>) => setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const combo = (row: RuleRow) => `${row.projectId}:${row.ticketType}`;
  const duplicated = new Set(rows.map(combo).filter((value, index, all) => all.indexOf(value) !== index));
  const missingTeam = rows.some((row) => !row.teamId);
  const dirty = JSON.stringify(rows) !== saved;
  const activeTeams = teams.items.filter((team) => team.isActive);

  async function save() {
    const body = { items: rows!.map((row) => ({ projectId: row.projectId || null, ticketType: row.ticketType || null, teamId: row.teamId, assigneeId: row.assigneeId || null })) };
    await run(async () => {
      const page = await api<{ items: Rule[] }>("PUT", "/admin/assignment-rules", { body });
      const next = toRows(page.items);
      setRows(next);
      setSaved(JSON.stringify(next));
    }, "기본 배정 규칙을 저장했습니다. 다음 접수부터 적용합니다.");
  }

  return (
    <>
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        새 티켓이 접수되면 아래 규칙으로 팀과 담당자를 정합니다. 프로젝트와 유형이 모두 맞는 규칙, 프로젝트만 맞는 규칙, 유형만 맞는 규칙, 전체 규칙 순으로 하나를 고릅니다. 비활성 팀의 규칙은 건너뛰고, 담당자가 팀 구성원이 아니게 되면 팀만 정합니다.
      </p>
      {activeTeams.length === 0 ? <InlineNotification className="mb-4" kind="info" lowContrast hideCloseButton title="활성 팀이 없습니다." subtitle="팀 탭에서 팀을 먼저 만드세요." /> : null}
      {rows.length === 0 ? <Empty text="규칙이 없습니다. 규칙이 없으면 새 티켓은 미배정으로 들어오고 관리자에게 알립니다." /> : null}
      {rows.length ? (
        <Table size="md" aria-label="기본 배정 규칙">
          <TableHead>
            <TableRow>
              <TableHeader>프로젝트</TableHeader>
              <TableHeader>유형</TableHeader>
              <TableHeader>팀</TableHeader>
              <TableHeader>담당자</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => {
              const team = teams.items.find((t) => t.id === row.teamId);
              const teamChoices = team && !team.isActive ? [...activeTeams, team] : activeTeams;
              const dup = duplicated.has(combo(row));
              return (
                <TableRow key={row.key}>
                  <TableCell>
                    <Select id={`rule-project-${row.key}`} size="sm" labelText="프로젝트" hideLabel value={row.projectId} invalid={dup} invalidText="같은 프로젝트·유형 조합이 이미 있습니다." onChange={(e) => set(row.key, { projectId: e.target.value })}>
                      <SelectItem value="" text="전체" />
                      {projects.items.map((p) => (
                        <SelectItem key={p.id} value={p.id} text={p.isActive ? p.name : `${p.name} (비활성)`} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select id={`rule-type-${row.key}`} size="sm" labelText="유형" hideLabel value={row.ticketType} invalid={dup} onChange={(e) => set(row.key, { ticketType: e.target.value })}>
                      <SelectItem value="" text="전체" />
                      {Object.entries(TYPE_NAMES).map(([code, label]) => (
                        <SelectItem key={code} value={code} text={label} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select
                      id={`rule-team-${row.key}`}
                      size="sm"
                      labelText="팀"
                      hideLabel
                      value={row.teamId}
                      invalid={!row.teamId}
                      invalidText="팀을 고르세요."
                      onChange={(e) => {
                        const next = teams.items.find((t) => t.id === e.target.value);
                        set(row.key, { teamId: e.target.value, ...(next && !next.members.some((m) => m.id === row.assigneeId) ? { assigneeId: "" } : {}) });
                      }}
                    >
                      <SelectItem value="" text="팀 고르기" disabled />
                      {teamChoices.map((t) => (
                        <SelectItem key={t.id} value={t.id} text={t.isActive ? t.name : `${t.name} (비활성)`} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Select id={`rule-assignee-${row.key}`} size="sm" labelText="담당자" hideLabel value={row.assigneeId} disabled={!team} onChange={(e) => set(row.key, { assigneeId: e.target.value })}>
                      <SelectItem value="" text="정하지 않음 (팀만)" />
                      {(team?.members ?? []).map((m) => (
                        <SelectItem key={m.id} value={m.id} text={m.name} />
                      ))}
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Button kind="ghost" size="sm" onClick={() => setRows(rows.filter((r) => r.key !== row.key))}>
                      빼기
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      <div className="mt-4 flex gap-2">
        <Button kind="tertiary" size="md" disabled={activeTeams.length === 0} onClick={() => setRows([...rows, { key: `new-${Math.random()}`, projectId: "", ticketType: "", teamId: activeTeams[0]?.id ?? "", assigneeId: "" }])}>
          규칙 추가
        </Button>
        <Button size="md" disabled={!dirty || duplicated.size > 0 || missingTeam} onClick={() => void save()}>
          전체 저장
        </Button>
        {dirty ? (
          <Button kind="ghost" size="md" onClick={() => setRows(JSON.parse(saved))}>
            되돌리기
          </Button>
        ) : null}
      </div>
    </>
  );
}

// ── 조직과 메일 ─────────────────────────────────────────────────

type Mail = { id: string; kind: string; toEmail: string; status: string; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null };
const MAIL_KIND = MAIL_KIND_NAMES;

type Organization = { name: string; timezone: string; waitingReminderDays: number; waitingCloseDays: number; reopenRequestDays: number };
type OrgForm = { name: string; timezone: string; waitingReminderDays: string; waitingCloseDays: string; reopenRequestDays: string };

function OrganizationTab({ guarded }: { guarded: Guard }) {
  const [org, setOrg] = useState<OrgForm | null>(null);
  const mails = useList<Mail>("/admin/mail-deliveries?limit=50");
  const { run, banner, failure } = useAction();
  useEffect(() => {
    api<Organization>("GET", "/admin/organization").then(
      (row) =>
        setOrg({
          name: row.name,
          timezone: row.timezone,
          waitingReminderDays: String(row.waitingReminderDays),
          waitingCloseDays: String(row.waitingCloseDays),
          reopenRequestDays: String(row.reopenRequestDays),
        }),
      () => undefined,
    );
  }, []);
  if (!org) return null;
  const num = (value: string) => (/^\d+$/.test(value) ? Number(value) : NaN);
  const reminder = num(org.waitingReminderDays);
  const close = num(org.waitingCloseDays);
  const reopen = num(org.reopenRequestDays);
  const problems = {
    waitingReminderDays: !(reminder >= 1 && reminder <= 60) ? "1에서 60 사이로 적어 주세요." : undefined,
    waitingCloseDays: !(close >= 2 && close <= 90) ? "2에서 90 사이로 적어 주세요." : close <= reminder ? "다시 알림보다 길어야 합니다." : undefined,
    reopenRequestDays: !(reopen >= 1 && reopen <= 90) ? "1에서 90 사이로 적어 주세요." : undefined,
  };
  const serverProblem = (name: string) => fieldText(failure?.fieldCode(name));
  const days = (name: keyof typeof problems, label: string, helper: string) => (
    <TextInput
      id={`org-${name}`}
      labelText={label}
      helperText={helper}
      inputMode="numeric"
      value={org[name]}
      invalid={!!problems[name] || !!serverProblem(name)}
      invalidText={problems[name] ?? serverProblem(name)}
      onChange={(e) => setOrg({ ...org, [name]: e.target.value.replace(/\D/g, "") })}
    />
  );
  return (
    <>
      {banner}
      <div className="max-w-xl">
        <Stack gap={5}>
          <TextInput id="org-name" labelText="조직 이름" helperText="초대 메일과 화면에 보입니다." maxLength={100} value={org.name} onChange={(e) => setOrg({ ...org, name: e.target.value })} />
          <Select id="org-timezone" labelText="시간대" helperText="운영 현황의 오늘·최근 7일과 투입시간의 작업일을 이 시간대로 셉니다." value={org.timezone} onChange={(e) => setOrg({ ...org, timezone: e.target.value })}>
            {timeZones(org.timezone).map((zone) => (
              <SelectItem key={zone} value={zone} text={zone} />
            ))}
          </Select>
          <h2 className="text-base font-semibold">답변 대기와 종료</h2>
          {days("waitingReminderDays", "다시 알림 (일)", "답변 대기에서 요청자가 이 일수 동안 답하지 않으면 한 번 더 알립니다. 1 ~ 60일.")}
          {days("waitingCloseDays", "무응답 종료 (일)", "답변 대기가 이 일수를 넘기면 요청자 무응답으로 종료합니다. 고객사마다 따로 정할 수 있습니다. 2 ~ 90일.")}
          {days("reopenRequestDays", "재오픈 요청 기간 (일)", "종료 뒤 이 일수 안에 요청자가 답하면 재오픈 요청으로 받습니다. 1 ~ 90일.")}
          <div>
            <Button
              disabled={!org.name.trim() || Object.values(problems).some(Boolean)}
              onClick={() =>
                void run(
                  () =>
                    guarded(() =>
                      api("PATCH", "/admin/organization", {
                        body: { name: org.name.trim(), timezone: org.timezone, waitingReminderDays: reminder, waitingCloseDays: close, reopenRequestDays: reopen },
                      }),
                    ),
                  "저장했습니다.",
                )
              }
            >
              저장
            </Button>
          </div>
        </Stack>
      </div>
      <h2 className="mb-2 mt-10 text-lg font-semibold">메일 발송 기록</h2>
      {mails.items.length === 0 ? <Empty text="보낸 메일이 없습니다." /> : null}
      {mails.items.length ? (
        <ScrollableRegion label="메일 발송 기록 가로 스크롤">
          <Table size="md" aria-label="메일 발송 기록">
            <TableHead>
              <TableRow>
                <TableHeader>종류</TableHeader>
                <TableHeader>받는 사람</TableHeader>
                <TableHeader>상태</TableHeader>
                <TableHeader>시도</TableHeader>
                <TableHeader>만든 시각</TableHeader>
                <TableHeader>오류</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {mails.items.map((mail) => (
                <TableRow key={mail.id}>
                  <TableCell>{MAIL_KIND[mail.kind]}</TableCell>
                  <TableCell>{mail.toEmail}</TableCell>
                  <TableCell>
                    <Tag type={mail.status === "sent" ? "green" : mail.status === "failed" ? "red" : "blue"} size="sm">
                      {MAIL_STATE[mail.status]}
                    </Tag>
                  </TableCell>
                  <TableCell>{mail.attempts}</TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(mail.createdAt)}</TableCell>
                  <TableCell>{mail.lastError ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollableRegion>
      ) : null}
    </>
  );
}

// ── GitHub (API 명세 14.2) ──────────────────────────────────────

type GitHubRepo = { id: string; fullName: string; isPrivate: boolean; accessible: boolean; allowed: boolean };
type GitHubView = {
  configured: boolean;
  installation: { id: string; accountLogin: string; accountType: string; status: string } | null;
  repositories: GitHubRepo[];
  settingsVersion: number;
};
export type GitHubReturn = { result: "connected" | "failed"; reason?: string };
const INSTALLATION_STATE: Record<string, [string, "green" | "red" | "gray"]> = { active: ["활성", "green"], suspended: ["중지됨", "red"], removed: ["연결 끊김", "gray"] };
const SETUP_FAILURE: Record<string, string> = {
  state: "연결 요청이 만료됐거나 다른 세션에서 시작됐습니다. 이 화면에서 다시 연결해 주세요.",
  auth: "GitHub 사용자 인증을 받지 못했습니다. 설치 중 인증 요청을 허용했는지 확인하고 다시 연결해 주세요.",
  installation: "이 설치에 접근할 수 없거나 다른 조직에 이미 연결된 설치입니다. GitHub에서 설치한 계정을 확인해 주세요.",
  config: "서버에 GitHub App 설정이 없어 연결하지 못했습니다.",
};

function GitHubTab({ guarded, returned }: { guarded: Guard; returned?: GitHubReturn }) {
  const [view, setView] = useState<GitHubView | null>(null);
  const [loadError, setLoadError] = useState("");
  // 고친 허용 목록. null 이면 서버 값 그대로.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { run, banner } = useAction();
  const [back] = useState(returned);

  const load = useCallback(
    () =>
      api<GitHubView>("GET", "/admin/github/installation").then(
        (next) => {
          setView(next);
          setPicked(null);
          setLoadError("");
        },
        (failure) => setLoadError(failureText(failure)),
      ),
    [],
  );
  useEffect(() => {
    void load();
    // 복귀 결과는 한 번만 보여 준다. 새로 고쳐도 다시 뜨지 않게 주소에서 지운다.
    if (returned) window.history.replaceState(null, "", "/admin/settings?tab=github");
  }, [load, returned]);

  const busyRun = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const ok = await run(action, done);
    setBusy(false);
    return ok;
  };

  if (!view) return loadError ? <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} /> : null;
  const installation = view.installation;
  const allowed = picked ?? new Set(view.repositories.filter((r) => r.allowed).map((r) => r.id));
  const changed = picked !== null && (view.repositories.some((r) => r.allowed !== picked.has(r.id)));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const start = () =>
    busyRun(async () => {
      const { url } = await api<{ url: string }>("POST", "/admin/github/installations/start");
      window.location.assign(url);
    }, "GitHub으로 이동합니다.");
  const save = () =>
    busyRun(async () => {
      // 접근이 끊긴 저장소는 허용할 수 없다(서버가 422로 거절한다).
      const ids = view.repositories.filter((r) => r.accessible && allowed.has(r.id)).map((r) => r.id);
      try {
        setView(await guarded(() => api<GitHubView>("PUT", "/admin/github/installation/repositories", { body: { settingsVersion: view.settingsVersion, repositoryIds: ids } })));
        setPicked(null);
      } catch (failure) {
        if (!isConflict(failure)) throw failure;
        await load();
        throw new ApiFailure(409, "VERSION_CONFLICT", CONFLICT_TEXT);
      }
    }, "사용할 저장소를 저장했습니다.");

  return (
    <>
      {back?.result === "connected" ? (
        <InlineNotification className="mb-4" kind="success" lowContrast title="GitHub App을 연결했습니다." subtitle="아래에서 이관에 쓸 저장소를 허용하세요." />
      ) : back?.result === "failed" ? (
        <InlineNotification className="mb-4" kind="error" lowContrast title="GitHub App을 연결하지 못했습니다." subtitle={`${SETUP_FAILURE[back.reason ?? ""] ?? "다시 시도해 주세요."} 기존 설정은 그대로입니다.`} />
      ) : null}
      {banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        담당자가 티켓을 GitHub 이슈로 이관하고, 이슈와 PR 진행을 티켓에서 봅니다. 조직에 GitHub App 설치 하나를 연결하고, 그 설치가 접근할 수 있는 저장소 가운데 이관에 쓸 것만 허용합니다.
        프로젝트마다 허용한 저장소 하나를 고릅니다.
      </p>
      {!view.configured ? (
        <InlineNotification
          className="mb-4"
          kind="info"
          lowContrast
          hideCloseButton
          title="서버에 GitHub App 설정이 없습니다."
          subtitle="GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_WEBHOOK_SECRET을 서버 환경에 넣고 다시 시작하면 연결할 수 있습니다."
        />
      ) : null}
      <Toolbar>
        {view.configured ? (
          <Button size="md" kind={installation ? "tertiary" : "primary"} disabled={busy} onClick={() => void start()}>
            {installation ? "다른 설치로 다시 연결" : "GitHub App 연결"}
          </Button>
        ) : null}
        {installation && view.configured ? (
          <Button size="md" kind="ghost" disabled={busy} onClick={() => void busyRun(async () => setView(await api<GitHubView>("POST", "/admin/github/installation/sync")), "GitHub에서 저장소 목록을 다시 읽었습니다.")}>
            저장소 다시 읽기
          </Button>
        ) : null}
        {installation ? (
          <Button size="md" kind="danger--ghost" disabled={busy} onClick={() => setConfirming(true)}>
            연결 끊기
          </Button>
        ) : null}
      </Toolbar>

      {installation ? (
        <>
          <dl className="mb-6 flex flex-wrap gap-x-10 gap-y-2 text-sm">
            <div>
              <dt className="text-xs text-(--cds-text-helper)">설치 계정</dt>
              <dd className="font-mono">{installation.accountLogin}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--cds-text-helper)">계정 종류</dt>
              <dd>{installation.accountType === "Organization" ? "조직" : installation.accountType === "User" ? "개인" : installation.accountType}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--cds-text-helper)">상태</dt>
              <dd>
                <Tag size="sm" type={INSTALLATION_STATE[installation.status]?.[1] ?? "gray"}>
                  {INSTALLATION_STATE[installation.status]?.[0] ?? installation.status}
                </Tag>
              </dd>
            </div>
          </dl>
          {installation.status === "suspended" ? (
            <InlineNotification className="mb-4" kind="warning" lowContrast hideCloseButton title="GitHub에서 설치가 중지됐습니다." subtitle="다시 켤 때까지 새 이관을 할 수 없습니다." />
          ) : null}
          <h2 className="mb-2 text-lg font-semibold">사용할 저장소</h2>
          {view.repositories.length === 0 ? (
            <Empty text="이 설치가 접근할 수 있는 저장소가 없습니다. GitHub에서 설치의 저장소 접근을 고친 뒤 다시 읽어 주세요." />
          ) : (
            <Table size="md" aria-label="사용할 저장소">
              <TableHead>
                <TableRow>
                  <TableHeader>허용</TableHeader>
                  <TableHeader>저장소</TableHeader>
                  <TableHeader>공개 범위</TableHeader>
                  <TableHeader>접근</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {view.repositories.map((repo) => (
                  <TableRow key={repo.id}>
                    <TableCell>
                      <Checkbox
                        id={`repo-${repo.id}`}
                        labelText={`${repo.fullName} 허용`}
                        hideLabel
                        disabled={!repo.accessible}
                        checked={repo.accessible && allowed.has(repo.id)}
                        onChange={(_, { checked }) => toggle(repo.id, checked)}
                      />
                    </TableCell>
                    <TableCell className="font-mono">{repo.fullName}</TableCell>
                    <TableCell>{repo.isPrivate ? "비공개" : "공개"}</TableCell>
                    <TableCell>
                      {repo.accessible ? (
                        <Tag size="sm" type="green">
                          접근 가능
                        </Tag>
                      ) : (
                        <Tag size="sm" type="red">
                          접근 끊김
                        </Tag>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {view.repositories.length ? (
            <div className="mt-4 flex gap-2">
              <Button size="md" disabled={busy || !changed} onClick={() => void save()}>
                저장
              </Button>
              {changed ? (
                <Button size="md" kind="ghost" onClick={() => setPicked(null)}>
                  되돌리기
                </Button>
              ) : null}
            </div>
          ) : null}
          <p className="mt-2 text-xs text-(--cds-text-helper)">허용을 풀면 그 저장소를 쓰는 프로젝트는 새 이관을 할 수 없습니다. 이미 연결된 이슈의 진행은 계속 받아 옵니다. 저장은 비밀번호를 다시 확인합니다.</p>
        </>
      ) : (
        <Empty text={view.configured ? "연결된 GitHub App 설치가 없습니다." : "GitHub App 설정이 없어 연결할 수 없습니다."} />
      )}

      {installation ? <GithubAccounts /> : null}

      <Modal
        open={confirming}
        danger
        size="sm"
        modalHeading="GitHub 연결 끊기"
        primaryButtonText="연결 끊기"
        secondaryButtonText="취소"
        primaryButtonDisabled={busy}
        onRequestClose={() => setConfirming(false)}
        onRequestSubmit={async () => {
          const ok = await busyRun(async () => setView(await guarded(() => api<GitHubView>("POST", "/admin/github/installation/disconnect"))), "GitHub 연결을 끊었습니다.");
          if (ok) setConfirming(false);
        }}
      >
        <p className="text-sm">
          unknot에서 이 설치를 끊습니다. 새 이관을 할 수 없고, GitHub 쪽 설치는 지우지 않습니다. 완전히 지우려면 GitHub의 설정에서 App을 제거하세요. 비밀번호를 다시 확인합니다.
        </p>
      </Modal>
    </>
  );
}

const TAB_KEYS = ["users", "customers", "request-config", "forms", "mailboxes", "projects", "teams", "rules", "calendars", "sla", "policies", "integrations", "channels", "monitoring", "github", "organization", "automation"];

export function Settings({ tab, githubReturn }: { tab?: string; githubReturn?: GitHubReturn } = {}) {
  const { guarded, dialog } = useReauth();
  const customers = useList<Customer>("/admin/customers?limit=100");
  const forms = useList<Form>("/admin/request-forms");
  const active = customers.items.filter((customer) => customer.isActive);
  // 열려 있는 탭만 그린다. 탭을 열 때마다 목록을 새로 읽는다.
  const [selected, setSelected] = useState(() => Math.max(0, TAB_KEYS.indexOf(tab ?? "")));
  const panels = [
    <UsersTab key="users" customers={active} guarded={guarded} />,
    <CustomersTab key="customers" onChange={() => void customers.reload()} />,
    <RequestConfigTab key="request-config" />,
    <FormsTab key="forms" customers={active} onChange={() => void forms.reload()} />,
    <MailboxesTab key="mailboxes" customers={active} guarded={guarded} />,
    <ProjectsTab key="projects" forms={forms.items} />,
    <TeamsTab key="teams" />,
    <RulesTab key="rules" />,
    <CalendarsTab key="calendars" />,
    <SlaPoliciesTab key="sla" customers={active} />,
    <PoliciesTab key="policies" customers={active} />,
    <IntegrationsTab key="integrations" customers={active} guarded={guarded} />,
    <ChannelsTab key="channels" guarded={guarded} />,
    <MonitoringTab key="monitoring" customers={active} guarded={guarded} />,
    <GitHubTab key="github" guarded={guarded} returned={githubReturn} />,
    <OrganizationTab key="organization" guarded={guarded} />,
    <OpsAutomationSettings key="automation" />,
  ];
  return (
    <>
      <Tabs selectedIndex={selected} onChange={({ selectedIndex }) => setSelected(selectedIndex)}>
        <TabList aria-label="운영 설정" contained>
          <Tab>사용자</Tab>
          <Tab>고객사</Tab>
          <Tab>요청 양식</Tab>
          <Tab>공개 양식</Tab>
          <Tab>수신 메일함</Tab>
          <Tab>프로젝트·위젯</Tab>
          <Tab>팀</Tab>
          <Tab>기본 배정</Tab>
          <Tab>영업 캘린더</Tab>
          <Tab>고객 SLA 정책</Tab>
          <Tab>처리 정책</Tab>
          <Tab>연동</Tab>
          <Tab>알림 채널</Tab>
          <Tab>모니터링 소스</Tab>
          <Tab>GitHub</Tab>
          <Tab>조직</Tab>
          <Tab>자동화</Tab>
        </TabList>
        <TabPanels>
          {panels.map((panel, index) => (
            <TabPanel key={index}>{selected === index ? panel : null}</TabPanel>
          ))}
        </TabPanels>
      </Tabs>
      {dialog}
    </>
  );
}
