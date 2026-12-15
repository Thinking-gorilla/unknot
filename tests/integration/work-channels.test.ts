import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as submitTicket } from "@/app/api/v1/tickets/route";
import { GET as list, POST as create } from "@/app/api/v1/work-channels/route";
import { PATCH as patch } from "@/app/api/v1/work-channels/[id]/route";
import { GET as feed, PATCH as update, POST as post } from "@/app/api/v1/work-channels/[id]/messages/route";
import { GET as people } from "@/app/api/v1/work-channels/[id]/people/route";
import { customers, projects, projectMembers, teams, teamMembers, tickets } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { dispatchChannels } from "@/server/services/channels";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const admin = client({ ip: "198.51.100.201" });
const staff = client({ ip: "198.51.100.202" });
const restricted = client({ ip: "198.51.100.203" });
const customer = client({ ip: "198.51.100.204" });
const outside = client({ ip: "198.51.100.205" });
const url = "/api/v1/work-channels";
const password = "correct horse battery 9";
let orgId: number;
let staffId: string;
let restrictedId: string;
let teamId: string;
let projectId: string;
let projectDbId: number;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "운영 조직");
  const other = await createOrganization(t.db, "다른 조직");
  orgId = org.id;
  const [company] = await t.db.insert(customers).values({ organizationId: orgId, name: "비공개 고객사" }).returning();
  const [team] = await t.db.insert(teams).values({ organizationId: orgId, name: "운영팀" }).returning();
  teamId = team.publicId;
  const [project] = await t.db.insert(projects).values({ organizationId: orgId, name: "포털" }).returning();
  projectId = project.publicId;
  projectDbId = project.id;
  for (const [label, role, browser] of [
    ["admin", "admin", admin], ["staff", "agent", staff], ["restricted", "agent", restricted],
    ["customer", "customer", customer], ["outside", "admin", outside],
  ] as const) {
    const email = `${label}@work-channels.test`;
    const user = await createHumanUser(t.db, {
      organizationId: label === "outside" ? other.id : orgId, email, name: label, role, password,
      allCustomers: label === "staff", ...(role === "customer" ? { customerId: company.id } : {}),
    });
    if (label === "staff") {
      staffId = user.publicId;
      await t.db.insert(teamMembers).values({ organizationId: orgId, teamId: team.id, userId: user.id });
      await t.db.insert(projectMembers).values({ projectId: project.id, userId: user.id, role: "member" });
    }
    if (label === "restricted") restrictedId = user.publicId;
    expect((await browser.call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  }
});
afterAll(() => t.close());

const channel = (name: string, fields: object = {}) => admin.call(create, "POST", url, {
  body: { name, description: "", events: ["ticket_created", "mail_held", "repository_deployment"], ...fields },
});
const timeline = (who: typeof admin, id: string, query = "") => who.call(feed, "GET", `${url}/${id}/messages?${query}`, { params: { id } });
const write = (who: typeof admin, id: string, body: object) => who.call(post, "POST", `${url}/${id}/messages`, { params: { id }, body });
const act = (who: typeof admin, id: string, body: object) => who.call(update, "PATCH", `${url}/${id}/messages`, { params: { id }, body });
const configure = (who: typeof admin, id: string, body: object) => who.call(patch, "PATCH", `${url}/${id}`, { params: { id }, body });
const summary = (who: typeof admin) => who.call(list, "GET", `${url}?summary=true`);

it("채널 범위를 적용하고 메시지·스레드·검색·고정·확인·멘션을 연다", async () => {
  const team = await channel("배포 운영", { teamId });
  expect(team.status).toBe(201);
  const id = team.body.id;
  expect((await channel("배포 운영")).status).toBe(422);
  expect((await staff.call(create, "POST", url, { body: { name: "권한", description: "", events: [] } })).status).toBe(403);
  expect((await timeline(restricted, id)).status).toBe(404);
  expect((await timeline(outside, id)).status).toBe(404);
  expect((await timeline(customer, id)).status).toBe(403);
  expect((await write(admin, id, { body: "참조할 수 없는 멘션", mentions: [restrictedId] })).status).toBe(422);

  const posted = await write(admin, id, { body: "배포 절차를 확인해 주세요.", mentions: [staffId] });
  expect(posted.status).toBe(201);
  expect((await summary(staff)).body.unreadCount).toBe(1);
  expect((await timeline(staff, id, "unread=true")).body.items[0]).toMatchObject({ unread: true, mentions: ["staff"] });

  const reply = await write(staff, id, { body: "재배포 성공", parentId: posted.body.id });
  expect(reply.status).toBe(201);
  expect((await timeline(staff, id, `parent=${posted.body.id}`)).body.items[0].body).toBe("재배포 성공");
  expect((await timeline(staff, id, "q=재배포")).body.items[0]).toMatchObject({ id: posted.body.id, replyCount: 1 });
  expect((await act(staff, id, { action: "pin", id: posted.body.id, active: true })).status).toBe(403);
  expect((await act(admin, id, { action: "pin", id: posted.body.id, active: true })).status).toBe(204);
  expect((await timeline(staff, id, "pinned=true")).body.items[0].id).toBe(posted.body.id);
  await act(staff, id, { action: "acknowledge", id: posted.body.id, active: true });
  expect((await summary(staff)).body.unreadCount).toBe(0);
  expect((await timeline(admin, id)).body.items[0]).toMatchObject({ acknowledgers: ["staff"], acknowledged: false });
  await act(staff, id, { action: "acknowledge", id: posted.body.id, active: false });
  expect((await timeline(admin, id)).body.items[0].acknowledgers).toEqual([]);

  expect((await configure(staff, id, { action: "subscribe", mode: "muted", events: [] })).status).toBe(204);
  await write(admin, id, { body: "조용히 표시", parentId: posted.body.id, mentions: [staffId] });
  expect((await summary(staff)).body.unreadCount).toBe(0);
  expect((await configure(staff, id, { action: "subscribe", mode: "mentions", events: [] })).status).toBe(204);
  t.advance(1000);
  const mention = await write(admin, id, { body: "최신 메시지", parentId: posted.body.id, mentions: [staffId] });
  expect((await timeline(staff, id, "unread=true")).body.items[0].unreadReplies).toBe(1);
  expect((await act(staff, id, { action: "read", ids: [mention.body.id] })).status).toBe(204);
  expect((await summary(staff)).body.unreadCount).toBe(0);
  expect((await configure(admin, id, { action: "archive" })).status).toBe(204);
  expect((await timeline(staff, id)).status).toBe(404);
});

it("기존 티켓 접수·배포 알림을 받아 조회 범위, 구독, 원본 링크를 적용한다", async () => {
  const global = await channel("받은 요청");
  const project = await channel("운영 배포", { projectId, events: ["repository_deployment"] });
  expect(global.status).toBe(201);
  expect(project.status).toBe(201);
  expect((await configure(staff, global.body.id, { action: "subscribe", mode: "selected", events: ["ticket_created"] })).status).toBe(204);
  expect((await configure(staff, project.body.id, { action: "subscribe", mode: "all", events: [] })).status).toBe(204);
  t.advance(1000);

  const ticket = await customer.call(submitTicket, "POST", "/api/v1/tickets", {
    headers: { "idempotency-key": "work-channels-ticket-example" },
    body: { type: "bug", title: "비공개 오류", body: "오류 상세", reproSteps: "열기", expectedResult: "접속" },
  });
  expect(ticket.status).toBe(201);
  const rows = await timeline(staff, global.body.id);
  expect(rows.body.items[0]).toMatchObject({ event: "ticket_created", sourcePath: `/ops/tickets/${ticket.body.id}`, unread: true });
  const root = rows.body.items[0].id;
  expect((await timeline(restricted, global.body.id, "q=비공개")).body.items).toEqual([]);
  expect((await summary(restricted)).body.unreadCount).toBe(0);
  expect((await timeline(restricted, global.body.id, `parent=${root}`)).status).toBe(404);
  expect((await act(restricted, global.body.id, { action: "read", ids: [root] })).status).toBe(404);
  expect((await write(admin, global.body.id, { body: "비공개 스레드", parentId: root, mentions: [restrictedId] })).status).toBe(422);
  const mentionChoices = await admin.call(people, "GET", `${url}/${global.body.id}/people?parent=${root}`, { params: { id: global.body.id } });
  expect(mentionChoices.body.items).toEqual([{ id: staffId, name: "staff" }]);
  const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticket.body.id));
  expect(rows.body.items[0].body).toContain(`TKT-${row.number}`);

  for (let duplicate = 0; duplicate < 2; duplicate++) {
    await t.db.transaction((tx) => dispatchChannels(t.app, tx, {
      organizationId: orgId, kind: "repository_deployment", projectIds: [projectDbId],
      projectPaths: { [projectDbId]: `/ops/projects/${projectId}?tab=deployments` }, dedupeKey: "deployment-1",
      detail: { fullName: "team/fe", label: "FE", version: "1.0", environment: "production", result: "success" },
    }));
  }
  await t.db.transaction((tx) => dispatchChannels(t.app, tx, { organizationId: orgId, kind: "mail_held", detail: {} }));
  const deployments = await timeline(staff, project.body.id, "q=team/fe");
  expect(deployments.body.items).toHaveLength(1);
  expect(deployments.body.items[0]).toMatchObject({ sourcePath: `/ops/projects/${projectId}?tab=deployments` });
  expect((await timeline(staff, global.body.id, "q=보류")).body.items).toEqual([]);
  expect((await timeline(admin, global.body.id, "q=보류")).body.items).toHaveLength(1);
  expect((await summary(staff)).body.unreadCount).toBe(2);
});
