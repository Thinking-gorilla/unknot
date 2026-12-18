import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getConfig, PUT as putConfig } from "@/app/api/v1/admin/config/request-forms/route";
import { GET as listAutomation, POST as createAutomation } from "@/app/api/v1/admin/ops-automation/route";
import { PATCH as reviewIntake } from "@/app/api/v1/tickets/[ticketId]/intake-review/route";
import { POST as publishRelease } from "@/app/api/v1/tickets/[ticketId]/release-update/route";
import { POST as sendMessage } from "@/app/api/v1/tickets/[ticketId]/messages/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { PATCH as patchProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { GET as workspace } from "@/app/api/v1/projects/[projectId]/workspace/route";
import { GET as report } from "@/app/api/v1/reports/work/route";
import { PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as rateTicket } from "@/app/api/v1/tickets/[ticketId]/satisfaction/route";
import { POST as logTime } from "@/app/api/v1/tickets/[ticketId]/time-entries/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { GET as listTickets, POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as createChannel } from "@/app/api/v1/work-channels/route";
import { businessCalendars, checkRuns, customers, deploymentRecords, deployVerifications, githubInstallations, githubRepositories, githubTransfers, notifications, pullRequestLinks, qaResults, slaPolicies, ticketDeadlines, ticketEvents, tickets, users, workChannelMessages } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { sweepOpsAutomation } from "@/server/services/ops-automation";
import { sweepProjectAutomation } from "@/server/services/project-automation";
import { localDate } from "@/server/services/ticket-ops";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

const t = createTestApp();
const admin = client({ ip: "198.51.100.41" });
const customer = client({ ip: "198.51.100.42" });
const department = client({ ip: "198.51.100.43" });
const other = client({ ip: "198.51.100.44" });
let adminId = "";
let organizationId = 0;
const password = "workspace integration 17";

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "프로젝트 화면 시험");
  organizationId = org.id;
  const [a, b] = await t.db.insert(customers).values([{ organizationId, name: "고객지원팀" }, { organizationId, name: "다른 부서" }]).returning();
  for (const [session, role, name, customerId] of [
    [admin, "admin", "ops", undefined], [customer, "customer", "requester", a.id],
    [department, "customer_admin", "manager", a.id], [other, "customer", "other", b.id],
  ] as const) {
    const email = `${name}@work.test`;
    const user = await createHumanUser(t.db, { organizationId, role, name, email, password, customerId });
    if (role === "admin") adminId = user.publicId;
    expect((await session.call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("프로젝트 통합 화면과 요청 처리", () => {
  it("프로젝트 날짜·하위 작업·선행 작업을 저장하고 검증 요청을 한 번만 보낸다", async () => {
    const today = localDate(t.app.now(), "Asia/Seoul");
    const project = await admin.call(createProject, "POST", "/x", { body: { name: "업무 화면 시험" } });
    expect(project.status).toBe(201);
    const projectId = project.body.id;
    const planned = await admin.call(patchProject, "PATCH", "/x", {
      params: { projectId }, body: { expectedVersion: project.body.version, qaDate: today, releaseDate: today },
    });
    expect(planned.body).toMatchObject({ qaDate: today, releaseDate: today });
    const ticket = await customer.call(createTicket, "POST", "/x", {
      headers: { "idempotency-key": randomUUID() }, body: { type: "incident", title: "요청", body: "작업을 요청합니다." },
    });
    expect(ticket.status).toBe(201);
    const params = { ticketId: ticket.body.id };
    const assigned = await admin.call(patchTicket, "PATCH", "/x", {
      params, body: { expectedVersion: ticket.body.version, projectId, assigneeId: adminId, estimatedMinutes: 90 },
    });
    expect(assigned.body.estimatedMinutes).toBe(90);

    const fe = await admin.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "FE", parentTicketId: params.ticketId, status: "done" } });
    expect(fe.status).toBe(201);
    const be = await admin.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "BE", parentTicketId: params.ticketId, predecessorId: fe.body.id } });
    expect(be.status).toBe(201);
    expect(be.body.predecessor.id).toBe(fe.body.id);
    const cyclic = await admin.call(patchTask, "PATCH", "/x", { params: { taskId: fe.body.id }, body: { expectedVersion: fe.body.version, predecessorId: be.body.id } });
    expect(cyclic.status).toBe(422);
    const channel = await admin.call(createChannel, "POST", "/x", { body: { name: "프로젝트 QA", description: "", projectId, events: ["project_qa_ready"] } });
    expect(channel.status).toBe(201);
    expect(await sweepProjectAutomation(t.app)).toBe(0);
    expect((await admin.call(patchTask, "PATCH", "/x", { params: { taskId: be.body.id }, body: { expectedVersion: be.body.version, status: "done" } })).status).toBe(200);
    expect(await sweepProjectAutomation(t.app)).toBe(1);
    expect(await sweepProjectAutomation(t.app)).toBe(0);
    expect(await t.db.select().from(workChannelMessages).where(eq(workChannelMessages.event, "project_qa_ready"))).toHaveLength(1);

    const work = await admin.call(logTime, "POST", "/x", { params, body: { workDate: today, minutes: 120, phase: "implementation", note: "내부 작업 메모" } });
    expect(work.status).toBe(201);
    const priorMonth = new Date(Date.parse(today.slice(0, 7) + "-01") - 86_400_000).toISOString().slice(0, 10);
    expect((await admin.call(logTime, "POST", "/x", { params, body: { workDate: priorMonth, minutes: 45, phase: "analysis", note: "전월 작업" } })).status).toBe(201);
    const latest = await admin.call(getTicket, "GET", "/x", { params });
    expect(latest.body.childTasks.map((item: { title: string }) => item.title)).toEqual(["FE", "BE"]);
    const list = await admin.call(workspace, "GET", "/x", { params: { projectId } });
    expect(list.body.items).toEqual([expect.objectContaining({ title: "요청", estimatedMinutes: 90, minutes: 165 })]);
    expect((await other.call(workspace, "GET", "/x", { params: { projectId } })).status).toBe(403);
    const started = await admin.call(transition, "POST", "/x", { params, body: { action: "start", expectedVersion: latest.body.version } });
    const resolved = await admin.call(transition, "POST", "/x", { params, body: { action: "resolve", expectedVersion: started.body.version, message: "반영했습니다." } });
    expect(resolved.status).toBe(200);
    const closed = await customer.call(transition, "POST", "/x", { params, body: { action: "confirm", expectedVersion: resolved.body.version } });
    expect(closed.body.satisfaction).toBeNull();
    expect(closed.body).not.toHaveProperty("childTasks");
    const completedList = await admin.call(workspace, "GET", "/x", { params: { projectId } });
    expect(completedList.body.items[0]).toMatchObject({ through: "resolved", elapsedSeconds: closed.body.workSummary.elapsedSeconds });
    expect((await department.call(rateTicket, "POST", "/x", { params, body: { rating: 1 } })).status).toBe(403);
    expect((await customer.call(rateTicket, "POST", "/x", { params, body: { rating: 5, comment: "확인했습니다." } })).body.satisfaction.rating).toBe(5);
    expect((await customer.call(rateTicket, "POST", "/x", { params, body: { rating: 1 } })).body.satisfaction.rating).toBe(5);

    const month = today.slice(0, 7);
    const visible = await department.call(report, "GET", `/x?month=${month}`);
    expect(visible.status).toBe(200);
    expect(visible.body.totals).toMatchObject({ created: 1, resolved: 1, recordedResolved: 1, minutes: 120, ratings: 1 });
    expect(visible.body.phases).toEqual([{ phase: "implementation", label: "수정", minutes: 120 }]);
    const earlier = await department.call(report, "GET", `/x?month=${priorMonth.slice(0, 7)}`);
    expect(earlier.body.totals).toMatchObject({ created: 0, resolved: 0, minutes: 45 });
    expect(JSON.stringify(visible.body)).not.toContain("내부 작업 메모");
    expect((await other.call(report, "GET", `/x?month=${month}`)).body.items).toEqual([]);
  });

  it("접수 검토를 배정과 별도로 저장하고, 공개 답변이 필요한 요청을 찾는다", async () => {
    const result = await customer.call(createTicket, "POST", "/x", {
      headers: { "idempotency-key": randomUUID() }, body: { type: "incident", title: "접수함 시험", body: "확인이 필요합니다." },
    });
    expect(result.status).toBe(201);
    const params = { ticketId: result.body.id };
    const labels = (filter: string) => admin.call(listTickets, "GET", `/x?scope=all&open=true&${filter}`);
    expect((await labels("intake=pending")).body.items).toContainEqual(expect.objectContaining({ id: params.ticketId, intakeReviewedAt: null }));
    const assigned = await admin.call(patchTicket, "PATCH", "/x", { params,
      body: { expectedVersion: result.body.version, assigneeId: adminId } });
    expect(assigned.body.intakeReviewedAt).toBeNull();
    expect((await other.call(reviewIntake, "PATCH", "/x", { params, body: { expectedVersion: assigned.body.version } })).status).toBe(403);
    const reviewed = await admin.call(reviewIntake, "PATCH", "/x", { params, body: { expectedVersion: assigned.body.version } });
    expect(reviewed.body).toMatchObject({ intakeReviewedAt: expect.any(String), status: "new" });
    expect((await labels("intake=pending")).body.items).not.toContainEqual(expect.objectContaining({ id: params.ticketId }));
    expect((await admin.call(reviewIntake, "PATCH", "/x", { params, body: { expectedVersion: assigned.body.version, reviewed: false } })).status).toBe(409);
    expect((await admin.call(reviewIntake, "PATCH", "/x", { params, body: { expectedVersion: reviewed.body.version, reviewed: false } })).body.intakeReviewedAt).toBeNull();
    const post = (viewer: typeof admin, visibility: string) => viewer.call(sendMessage, "POST", "/x", {
      params, headers: { "idempotency-key": randomUUID() }, body: { visibility, body: "추가 정보입니다." },
    });
    expect((await post(customer, "public")).status).toBe(201);
    expect((await post(admin, "internal")).status).toBe(201);
    expect((await labels("intake=replied")).body.items).toContainEqual(expect.objectContaining({ id: params.ticketId }));
    expect((await post(admin, "public")).status).toBe(201);
    expect((await labels("intake=replied")).body.items).not.toContainEqual(expect.objectContaining({ id: params.ticketId }));
    expect((await customer.call(getTicket, "GET", "/x", { params })).body).not.toHaveProperty("intakeReviewedAt");
  });

  it("관리자 규칙이 SLA 임박과 작업 완료에 대해 지정 직원에게 한 번씩 알린다", async () => {
    const project = await admin.call(createProject, "POST", "/x", { body: { name: "규칙 시험" } });
    const projectId = project.body.id;
    const [calendar] = await t.db.insert(businessCalendars).values({ organizationId, name: "상시",
      hours: Array.from({ length: 7 }, () => [{ start: "00:00", end: "24:00" }]) }).returning();
    await t.db.insert(slaPolicies).values({ organizationId, name: "SLA 자동화 시험", calendarId: calendar.id,
      targets: { p1: { response: 60, resolution: 240 }, p2: { response: 120, resolution: 480 }, p3: { response: 120, resolution: 480 }, p4: { response: 480, resolution: 1920 } } });
    const request = await customer.call(createTicket, "POST", "/x", {
      headers: { "idempotency-key": randomUUID() }, body: { type: "incident", title: "알림 검증", body: "확인합니다." },
    });
    expect(request.status).toBe(201);
    const params = { ticketId: request.body.id };
    const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, params.ticketId));
    expect((await admin.call(patchTicket, "PATCH", "/x", { params, body: { expectedVersion: request.body.version, projectId } })).status).toBe(200);
    const now = t.app.now().getTime();
    await t.db.update(ticketDeadlines).set({ startedAt: new Date(now - 120_000), warnAt: new Date(now - 60_000), dueAt: new Date(now + 600_000) })
      .where(eq(ticketDeadlines.ticketId, ticket.id));
    const makeRule = (trigger: string) => ({ name: trigger, trigger, projectId, recipientId: adminId, isActive: true });
    expect((await customer.call(createAutomation, "POST", "/x", { body: makeRule("sla_unassigned") })).status).toBe(403);
    for (const trigger of ["sla_unassigned", "ready_for_qa"]) {
      const rule = await admin.call(createAutomation, "POST", "/x", { body: makeRule(trigger) });
      expect(rule.status).toBe(201);
    }
    const task = await admin.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "QA 전 작업", parentTicketId: params.ticketId } });
    expect(task.status).toBe(201);
    expect(await sweepOpsAutomation(t.app)).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect((await admin.call(patchTask, "PATCH", "/x", { params: { taskId: task.body.id },
      body: { expectedVersion: task.body.version, status: "done" } })).status).toBe(200);
    const simultaneous = await Promise.all([sweepOpsAutomation(t.app), sweepOpsAutomation(t.app)]);
    expect(simultaneous.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
    expect(await sweepOpsAutomation(t.app)).toEqual({ sent: 0, skipped: 0, failed: 0 });
    const notices = await t.db.select().from(notifications).where(eq(notifications.ticketId, ticket.id));
    expect(notices.filter((notice) => notice.kind === "sla_warning")).toHaveLength(1);
    expect(notices.filter((notice) => notice.kind === "project_qa_ready")).toHaveLength(1);
    expect((await admin.call(listAutomation, "GET", "/x")).body.runs).toMatchObject([
      expect.objectContaining({ ticketId: params.ticketId, status: "sent" }), expect.objectContaining({ ticketId: params.ticketId, status: "sent" }),
    ]);
  });

  it("요청 양식의 조건을 만족할 때만 추가 항목을 요구한다", async () => {
    const current = (await admin.call(getConfig, "GET", "/x")).body;
    const types = current.types.map((row: { type: string; visibility: string; isActive: boolean; requiredFields: string[] }) => ({
      type: row.type, isActive: row.isActive, visibility: row.visibility, requiredFields: row.requiredFields, defaultTeamId: null,
      ...(row.type === "incident" ? { conditionalFields: [{ whenField: "environment", equals: "운영", field: "reproSteps" }] } : {}),
    }));
    expect((await admin.call(putConfig, "PUT", "/x", { body: { version: current.version, types } })).status).toBe(200);
    const submit = (fields: object) => customer.call(createTicket, "POST", "/x", {
      headers: { "idempotency-key": randomUUID() }, body: { type: "incident", title: "환경별 폼", body: "조건을 검증합니다.", ...fields },
    });
    expect((await submit({ environment: "운영" })).body.error.fields).toContainEqual({ field: "reproSteps", code: "REQUIRED" });
    expect((await submit({ environment: "운영", reproSteps: "로그인 후 확인" })).status).toBe(201);
    expect((await submit({ environment: "검증" })).status).toBe(201);
    expect((await submit({ environment: "검증", reproSteps: "해당 없음" })).status).toBe(422);
  });

  it("이관·PR 검사·검증을 모아 보여 주고 운영 반영 확인 누락을 한 번 알린다", async () => {
    const now = t.app.now();
    const [staff] = await t.db.select().from(users).where(eq(users.publicId, adminId));
    const project = await admin.call(createProject, "POST", "/x", { body: { name: "개발 현황 시험" } });
    const projectId = project.body.id;
    const requester = await customer.call(createTicket, "POST", "/x", {
      headers: { "idempotency-key": randomUUID() }, body: { type: "incident", title: "운영 반영 대기", body: "배포 확인을 요청합니다." },
    });
    const linked = await admin.call(patchTicket, "PATCH", "/x", { params: { ticketId: requester.body.id },
      body: { expectedVersion: requester.body.version, projectId, assigneeId: adminId } });
    expect(linked.status).toBe(200);
    const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, requester.body.id));
    const [install] = await t.db.insert(githubInstallations).values({ organizationId, installationId: 112, accountLogin: "local-workspace", accountType: "Organization", connectedBy: staff.id }).returning();
    const [repository] = await t.db.insert(githubRepositories).values({ organizationId, installationRef: install.id, repoId: 113, fullName: "local-workspace/app", isPrivate: true }).returning();
    const [transfer] = await t.db.insert(githubTransfers).values({ organizationId, ticketId: ticket.id, repositoryId: repository.id,
      status: "linked", marker: "workspace-development", requestKey: "workspace-development", title: ticket.title, body: ticket.body,
      issueNumber: 3, issueUrl: "https://github.com/local-workspace/app/issues/3", linkKind: "created", linkedAt: now, createdBy: staff.id,
    }).returning();
    await t.db.insert(pullRequestLinks).values({ transferId: transfer.id, prNumber: 7, title: "작업", url: "https://github.com/local-workspace/app/pull/7", state: "merged", mergedAt: now });
    await t.db.insert(checkRuns).values({ repositoryId: repository.id, checkRunId: 4, headSha: "a".repeat(40), name: "lint", status: "completed", conclusion: "success", eventAt: now, prNumbers: [7] });
    const [qa] = await t.db.insert(qaResults).values({ ticketId: ticket.id, changeSetVersion: ticket.changeSetVersion, result: "passed",
      note: "통과", changeSet: { pullRequests: [], refs: [] }, recordedBy: staff.id, recordedAt: new Date(now.getTime() - 86_400_001),
    }).returning();
    expect((await admin.call(createChannel, "POST", "/x", { body: { name: "운영 확인", description: "", projectId, events: ["deployment_confirmation_missing"] } })).status).toBe(201);
    const development = await admin.call(workspace, "GET", "/x?view=development", { params: { projectId } });
    expect(development.status).toBe(200);
    expect(development.body.items).toMatchObject([{ qa: true, deploy: false, repositories: [{ issueNumber: 3, pulls: [{ number: 7, checks: [{ name: "lint", conclusion: "success" }] }] }] }]);
    expect(await sweepProjectAutomation(t.app)).toBe(1);
    expect(await sweepProjectAutomation(t.app)).toBe(0);
    const notice = await t.db.select().from(notifications).where(eq(notifications.kind, "deployment_confirmation_missing"));
    expect(notice).toHaveLength(1);
    expect(notice[0].userId).toBe(staff.id);

    const params = { ticketId: ticket.publicId };
    const release = { expectedVersion: linked.body.version, versionName: "2026.12", summary: "화면이 정상적으로 열립니다." };
    expect((await admin.call(publishRelease, "POST", "/x", { params, body: release })).body.error.code).toBe("VERIFICATION_REQUIRED");
    const [deployment] = await t.db.insert(deploymentRecords).values({ repositoryId: repository.id, externalId: "workspace-production",
      kind: "deployment", result: "success", isProduction: true, occurredAt: now }).returning();
    await t.db.insert(deployVerifications).values({ ticketId: ticket.id, repositoryId: repository.id, qaResultId: qa.id, source: "deployment",
      deploymentRecordId: deployment.id, versionRef: "internal-ref", verifiedAt: now, result: "success", evidence: "내부 증빙", reason: "확인", recordedBy: staff.id });
    await t.db.insert(ticketEvents).values({ ticketId: ticket.id, kind: "change_set_changed", isPublic: false, detail: { version: ticket.changeSetVersion },
      occurredAt: new Date(qa.recordedAt.getTime() - 900_000) });
    const published = await admin.call(publishRelease, "POST", "/x", { params, body: release });
    expect(published.status).toBe(200);
    expect((await admin.call(publishRelease, "POST", "/x", { params, body: release })).status).toBe(409);
    expect((await other.call(getTicket, "GET", "/x", { params })).status).toBe(404);
    const portal = await customer.call(getTicket, "GET", "/x", { params });
    expect(portal.body.releaseUpdate).toMatchObject({ versionName: release.versionName, summary: release.summary, rolledBack: false });
    expect(JSON.stringify(portal.body)).not.toContain("내부 증빙");
    const edited = await admin.call(publishRelease, "POST", "/x", { params, body: {
      ...release, expectedVersion: published.body.version, summary: "화면을 다시 열면 수정 사항이 적용됩니다.",
    } });
    expect(edited.status).toBe(200);
    expect(edited.body.can).toContain("edit_release");
    expect(edited.body.releaseUpdate.publishedAt).toBe(published.body.releaseUpdate.publishedAt);
    const month = localDate(now, "Asia/Seoul").slice(0, 7);
    const monthly = await department.call(report, "GET", `/x?month=${month}`);
    const item = monthly.body.items.find((row: { id: string }) => row.id === ticket.publicId);
    expect(item.release).toMatchObject({ versionName: release.versionName, summary: edited.body.releaseUpdate.summary });
    expect(item).not.toHaveProperty("wait");
    const staffReport = await admin.call(report, "GET", `/x?month=${month}`);
    expect(staffReport.body.items).toContainEqual(expect.objectContaining({ id: ticket.publicId, wait: expect.objectContaining({ deployMinutes: 1440 }) }));
    const [rollback] = await t.db.insert(deploymentRecords).values({ repositoryId: repository.id, externalId: "workspace-rollback",
      kind: "rollback", result: "success", isProduction: true, occurredAt: now }).returning();
    await t.db.update(deploymentRecords).set({ rolledBackAt: now, rolledBackById: rollback.id }).where(eq(deploymentRecords.id, deployment.id));
    expect((await customer.call(getTicket, "GET", "/x", { params })).body.releaseUpdate.rolledBack).toBe(true);

  });
});
