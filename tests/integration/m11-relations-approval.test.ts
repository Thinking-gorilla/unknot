import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getApprovalPolicies, PUT as putApprovalPolicies } from "@/app/api/v1/admin/config/approval-policies/route";
import { GET as getOlaPolicies, PUT as putOlaPolicies } from "@/app/api/v1/admin/config/ola-policies/route";
import { PUT as putResolutionPolicies } from "@/app/api/v1/admin/config/resolution-policies/route";
import { POST as decide } from "@/app/api/v1/tickets/[ticketId]/approval-decisions/route";
import { POST as reRequest } from "@/app/api/v1/tickets/[ticketId]/approval-requests/route";
import { GET as getApproval } from "@/app/api/v1/tickets/[ticketId]/approval/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as dispose } from "@/app/api/v1/tickets/[ticketId]/no-deploy-dispositions/route";
import { GET as getOla } from "@/app/api/v1/tickets/[ticketId]/ola/route";
import { DELETE as deleteRelation } from "@/app/api/v1/tickets/[ticketId]/relations/[relationId]/route";
import { GET as listRelations, POST as addRelation } from "@/app/api/v1/tickets/[ticketId]/relations/route";
import { POST as feedback } from "@/app/api/v1/tickets/[ticketId]/resolution-feedback/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import {
  auditLogs,
  customers,
  githubInstallations,
  githubRepositories,
  githubTransfers,
  notifications,
  pullRequestLinks,
  teamMembers,
  teams,
  ticketEvents,
  tickets,
  type users,
} from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { sweepResolved } from "@/server/services/ticket-ops";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
const PASSWORD = "correct horse battery 9";
const DAY = 86_400_000;
let n = 0;
const key = () => `m11-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.111" });
const agent = client({ ip: "198.51.100.112" });
const agent2 = client({ ip: "198.51.100.113" });
const dev = client({ ip: "198.51.100.114" });
const scoped = client({ ip: "198.51.100.115" });
const approver = client({ ip: "198.51.100.116" });
const customerApprover = client({ ip: "198.51.100.119" });
const custA = client({ ip: "198.51.100.117" });
const custB = client({ ip: "198.51.100.118" });
const u: Record<string, typeof users.$inferSelect> = {};
const team: Record<string, string> = {};
let orgId = 0;
let customerB = "";

type C = ReturnType<typeof client>;
const submit = async (c: C, body: Record<string, unknown>) => {
  const reply = await c.call(createTicket, "POST", "/api/v1/tickets", { body, headers: { "idempotency-key": key() } });
  expect(reply.status).toBe(201);
  return reply.body.id as string;
};
const incident = (c: C, title = "결제가 멈췄습니다") => submit(c, { type: "incident", title, body: "결제 화면이 멈춥니다" });
const version = async (id: string) => (await admin.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.version as number;
const patch = async (id: string, body: Record<string, unknown>) =>
  admin.call(patchTicket, "PATCH", "/x", { params: { ticketId: id }, body: { expectedVersion: await version(id), ...body } });
const move = async (c: C, id: string, action: string, message?: string) =>
  c.call(transition, "POST", "/x", { params: { ticketId: id }, body: { action, expectedVersion: await version(id), ...(message ? { message } : {}) } });
const disposeAs = async (c: C, id: string, body: Record<string, unknown>) =>
  c.call(dispose, "POST", "/x", { params: { ticketId: id }, body: { expectedVersion: await version(id), evidence: "내부 확인 결과", ...body } });
/** 담당자를 정하고 처리 중으로 둔다. */
async function working(id: string, who = u.agent) {
  expect((await patch(id, { assigneeId: who.publicId })).status).toBe(200);
  expect((await move(agent, id, "start")).status).toBe(200);
}
const internalId = async (id: string) => (await t.db.select().from(tickets).where(eq(tickets.publicId, id)))[0].id;

beforeAll(async () => {
  await resetDb(t.db);
  t.app.github = gh.client;
  const org = await createOrganization(t.db, "M11 조직");
  orgId = org.id;
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const [b] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 B" }).returning();
  customerB = b.publicId;
  const make = async (k: string, role: "admin" | "agent" | "customer" | "customer_admin", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m11.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("agent2", "agent", { allCustomers: true });
  await make("dev", "agent", { allCustomers: true });
  await make("scoped", "agent");
  await make("approver", "agent", { allCustomers: true });
  await make("custA", "customer", { customerId: a.id });
  await make("custB", "customer", { customerId: b.id });
  await make("customerApprover", "customer_admin", { customerId: a.id });
  const { agentCustomerAccess } = await import("@/server/db/schema");
  await t.db.insert(agentCustomerAccess).values({ organizationId: org.id, userId: u.scoped.id, customerId: a.id });
  for (const [name, members] of [
    ["지원팀", [u.agent.id, u.agent2.id]],
    ["개발팀", [u.dev.id]],
  ] as const) {
    const [row] = await t.db.insert(teams).values({ organizationId: org.id, name }).returning();
    team[name] = row.publicId;
    for (const userId of members) await t.db.insert(teamMembers).values({ organizationId: org.id, teamId: row.id, userId });
  }
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [agent2, "agent2"], [dev, "dev"], [scoped, "scoped"], [approver, "approver"], [custA, "custA"], [custB, "custB"], [customerApprover, "customerApprover"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m11.test`, password: PASSWORD } })).status).toBe(200);
  }
});
afterAll(t.close);

describe("AC-16 관련·중복 티켓", () => {
  it("다른 고객의 같은 장애를 대표에 연결하고, 이관은 대표에서만 한다", async () => {
    const primary = await incident(custA);
    const dup = await incident(custB);
    const linked = await agent.call(addRelation, "POST", "/x", { params: { ticketId: dup }, body: { kind: "duplicate", targetId: primary } });
    expect(linked.status).toBe(201);
    expect(linked.body.primary.ticket.id).toBe(primary);
    const fromPrimary = await agent.call(listRelations, "GET", "/x", { params: { ticketId: primary } });
    expect(fromPrimary.body.duplicates.map((d: { ticket: { id: string } }) => d.ticket.id)).toEqual([dup]);
    expect(fromPrimary.body.primary).toBeNull();

    // 중복 티켓의 새 이관은 대표로 안내하고, 대표는 이 검사에 걸리지 않는다.
    const blocked = await agent.call(preview, "POST", "/x", { params: { ticketId: dup }, body: { expectedVersion: await version(dup), title: "결제", summary: "요약" } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("USE_PRIMARY_TICKET");
    const fromMain = await agent.call(preview, "POST", "/x", { params: { ticketId: primary }, body: { expectedVersion: await version(primary), title: "결제", summary: "요약" } });
    expect(fromMain.body.error?.code).not.toBe("USE_PRIMARY_TICKET");
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: dup } })).body.can).not.toContain("transfer");

    // 고객별 접근은 그대로다. 자동으로 종료하지 않는다.
    expect((await custB.call(getTicket, "GET", "/x", { params: { ticketId: primary } })).status).toBe(404);
    const dupView = await custB.call(getTicket, "GET", "/x", { params: { ticketId: dup } });
    expect(dupView.status).toBe(200);
    expect(dupView.body.status).toBe("new");
    expect(JSON.stringify(dupView.body)).not.toContain(primary);
  });

  it("자기 연결, 권한 없는 연결, 연쇄 중복, 이미 있는 쌍은 거절한다", async () => {
    const a1 = await incident(custA, "A 장애 1");
    const a2 = await incident(custA, "A 장애 2");
    const b1 = await incident(custB, "B 장애");
    const self = await agent.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "related", targetId: a1 } });
    expect(self.body.error.fields).toEqual([{ field: "targetId", code: "NOT_ALLOWED" }]);
    // 고객 A만 보는 담당자는 고객 B 티켓과 연결할 수 없다.
    expect((await scoped.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "related", targetId: b1 } })).status).toBe(404);
    expect((await custA.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "related", targetId: a2 } })).status).toBe(403);

    expect((await agent.call(addRelation, "POST", "/x", { params: { ticketId: a2 }, body: { kind: "duplicate", targetId: a1 } })).status).toBe(201);
    // 대표가 다른 티켓의 중복이면(연쇄) 안 된다.
    const chain = await agent.call(addRelation, "POST", "/x", { params: { ticketId: b1 }, body: { kind: "duplicate", targetId: a2 } });
    expect(chain.body.error.fields).toEqual([{ field: "targetId", code: "NOT_ALLOWED" }]);
    // 대표인 티켓을 다시 중복으로 만들 수 없다(순환).
    const cycle = await agent.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "duplicate", targetId: b1 } });
    expect(cycle.body.error.fields).toEqual([{ field: "targetId", code: "NOT_ALLOWED" }]);
    const again = await agent.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "related", targetId: a2 } });
    expect(again.body.error.fields).toEqual([{ field: "targetId", code: "DUPLICATE" }]);

    // 고객 A만 보는 담당자에게 고객 B 관계는 숫자로만 보인다.
    expect((await agent.call(addRelation, "POST", "/x", { params: { ticketId: a1 }, body: { kind: "related", targetId: b1 } })).status).toBe(201);
    const limited = await scoped.call(listRelations, "GET", "/x", { params: { ticketId: a1 } });
    expect(limited.body.hidden).toBe(1);
    expect(limited.body.duplicates).toHaveLength(1);

    const rel = (await agent.call(listRelations, "GET", "/x", { params: { ticketId: a1 } })).body.related[0].relationId;
    expect((await agent.call(deleteRelation, "DELETE", "/x", { params: { ticketId: a1, relationId: rel } })).status).toBe(204);
    const events = await t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, await internalId(b1)));
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["relation_added", "relation_removed"]));
  });
});

describe("AC-17 배포 없는 처분", () => {
  it("해결형은 해결로, 종료형은 종료로 보내고 결과 분류를 돌려준다", async () => {
    const fixed = await incident(custA, "설정으로 해결");
    await working(fixed);
    const resolved = await disposeAs(agent, fixed, { reason: "config_change", customerMessage: "설정을 바꿔 해결했습니다." });
    expect(resolved.status).toBe(200);
    expect(resolved.body.disposition).toMatchObject({ reason: "config_change", category: "resolving" });
    expect(resolved.body.ticket.status).toBe("resolved");
    const seen = await custA.call(getTicket, "GET", "/x", { params: { ticketId: fixed } });
    expect(seen.body.messages.map((m: { body: string }) => m.body)).toContain("설정을 바꿔 해결했습니다.");
    expect(seen.body.messages.map((m: { body: string }) => m.body)).not.toContain("내부 확인 결과");

    const gone = await incident(custA, "재현 안 됨");
    await working(gone);
    const closed = await disposeAs(agent, gone, { reason: "cannot_reproduce", customerMessage: "재현되지 않았습니다." });
    expect(closed.body.disposition.category).toBe("closing");
    expect(closed.body.ticket.status).toBe("closed");
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: gone } })).body.disposition.reason).toBe("cannot_reproduce");
  });

  it("접수 상태의 티켓을 철회·무효 접수로 종료하고, 무효 접수는 고객 알림이 없다", async () => {
    const withdrawn = await incident(custA, "철회");
    expect((await disposeAs(admin, withdrawn, { reason: "withdrawn", customerMessage: "요청을 철회해 종료합니다." })).body.ticket.status).toBe("closed");

    const spam = await incident(custA, "스팸");
    expect((await disposeAs(admin, spam, { reason: "invalid", customerMessage: "안내" })).body.error.fields).toEqual([{ field: "customerMessage", code: "NOT_ALLOWED" }]);
    expect((await disposeAs(admin, spam, { reason: "withdrawn" })).body.error.fields).toEqual([{ field: "customerMessage", code: "REQUIRED" }]);
    const before = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.custA.id), eq(notifications.ticketId, await internalId(spam))));
    const invalid = await disposeAs(admin, spam, { reason: "invalid" });
    expect(invalid.body.ticket.status).toBe("closed");
    const after = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.custA.id), eq(notifications.ticketId, await internalId(spam))));
    expect(after.length).toBe(before.length);

    // 근거 없는 승인 거절·중복 처분은 거절된다. 배정되지 않은 담당자는 처분할 수 없다.
    const other = await incident(custA, "근거 없음");
    expect((await disposeAs(admin, other, { reason: "approval_rejected", customerMessage: "거절" })).body.error.fields).toEqual([{ field: "reason", code: "NOT_ALLOWED" }]);
    expect((await disposeAs(admin, other, { reason: "duplicate", customerMessage: "중복" })).body.error.fields).toEqual([{ field: "reason", code: "NOT_ALLOWED" }]);
    expect((await disposeAs(agent2, other, { reason: "withdrawn", customerMessage: "철회" })).status).toBe(403);
    // 해결형은 접수 상태에서 쓸 수 없다.
    expect((await disposeAs(admin, other, { reason: "already_fixed", customerMessage: "해결" })).body.error.code).toBe("INVALID_TRANSITION");
  });

  it("중복 처분은 대표 관계를 확인하고 대표는 그대로 둔다", async () => {
    const main = await incident(custA, "대표");
    const copy = await incident(custB, "중복");
    await agent.call(addRelation, "POST", "/x", { params: { ticketId: copy }, body: { kind: "duplicate", targetId: main } });
    expect((await disposeAs(admin, copy, { reason: "duplicate", customerMessage: "같은 문제로 함께 처리합니다." })).body.ticket.status).toBe("closed");
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: main } })).body.status).toBe("new");
  });

  it("병합된 연결 PR이 있으면 중복 외 처분을 거절하고 운영 확인 전에는 해결되지 않는다", async () => {
    const coded = await incident(custA, "코드 수정 건");
    await working(coded);
    const [inst] = await t.db.insert(githubInstallations).values({ organizationId: orgId, installationId: 9911, accountLogin: "acme", accountType: "Organization", connectedBy: u.admin.id }).returning();
    const [repo] = await t.db.insert(githubRepositories).values({ organizationId: orgId, installationRef: inst.id, repoId: 1, fullName: "acme/app", isPrivate: true }).returning();
    const now = t.app.now();
    const [transfer] = await t.db
      .insert(githubTransfers)
      .values({
        organizationId: orgId,
        ticketId: await internalId(coded),
        repositoryId: repo.id,
        status: "linked",
        marker: `m11-${Date.now()}`,
        requestKey: "k",
        title: "결제",
        body: "본문",
        issueNumber: 7,
        issueUrl: "https://github.com/acme/app/issues/7",
        linkKind: "created",
        linkedAt: now,
        createdBy: u.agent.id,
      })
      .returning();
    await t.db.insert(pullRequestLinks).values({ transferId: transfer.id, prNumber: 8, title: "fix", url: "https://github.com/acme/app/pull/8", state: "merged", mergedAt: now });
    for (const reason of ["cannot_reproduce", "config_change"]) {
      expect((await disposeAs(agent, coded, { reason, customerMessage: "안내" })).body.error.fields).toEqual([{ field: "reason", code: "NOT_ALLOWED" }]);
    }
    const resolve = await move(agent, coded, "resolve", "해결했습니다");
    expect(resolve.body.error.code).toBe("VERIFICATION_REQUIRED");
  });
});

describe("AC-18 고객 해결 확인과 무응답 종료", () => {
  const resolvedTicket = async (c: C, title: string) => {
    const id = await incident(c, title);
    await working(id);
    expect((await move(agent, id, "resolve", "해결했습니다")).status).toBe(200);
    return id;
  };
  const answer = async (c: C, id: string, body: Record<string, unknown>) =>
    c.call(feedback, "POST", "/x", { params: { ticketId: id }, body: { expectedVersion: await version(id), ...body } });

  it("수락하면 종료, 미해결이면 사유와 함께 처리 중으로 돌아간다", async () => {
    const ok = await resolvedTicket(custA, "수락할 건");
    const accepted = await answer(custA, ok, { accepted: true });
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe("closed");
    expect(accepted.body.closeReason).toBe("confirmed");

    const no = await resolvedTicket(custA, "거절할 건");
    expect((await answer(custA, no, { accepted: false })).body.error.fields).toEqual([{ field: "reason", code: "REQUIRED" }]);
    const rejected = await answer(custA, no, { accepted: false, reason: "아직 같은 오류가 납니다" });
    expect(rejected.body.status).toBe("in_progress");
    expect((await answer(agent, no, { accepted: true })).status).toBe(403);
    expect((await answer(custB, ok, { accepted: true })).status).toBe(404);
  });

  it("무응답 종료는 활성 정책에서만, 거절 뒤 다시 해결한 건은 새 해결 시각부터 센다", async () => {
    const set = await admin.call(putResolutionPolicies, "PUT", "/x", {
      body: {
        items: [
          { customerId: null, enabled: true, days: 3 },
          { customerId: customerB, enabled: false, days: 3 },
        ],
      },
    });
    expect(set.status).toBe(200);
    expect(set.body.items).toHaveLength(2);
    const silent = await resolvedTicket(custA, "무응답");
    const reworked = await resolvedTicket(custA, "거절 뒤 재해결");
    const optedOut = await resolvedTicket(custB, "B는 정책 꺼짐");

    t.advance(2 * DAY);
    await sweepResolved(t.app);
    // 이틀째: 고객이 거절하고 담당자가 다시 해결한다.
    const [ticketRow] = await t.db.select().from(tickets).where(eq(tickets.publicId, reworked));
    expect(ticketRow.status).toBe("resolved");
    t.advance(-2 * DAY);
    expect((await answer(custA, reworked, { accepted: false, reason: "다시 확인해 주세요" })).status).toBe(200);
    expect((await move(agent, reworked, "resolve", "다시 해결했습니다")).status).toBe(200);
    // 새 해결 시각을 이틀 뒤로 옮겨 둔다(그때 다시 해결한 것과 같다).
    await t.db.update(tickets).set({ resolvedAt: new Date(t.app.now().getTime() + 2 * DAY) }).where(eq(tickets.publicId, reworked));

    t.advance(3 * DAY + 60_000);
    const swept = await sweepResolved(t.app);
    t.advance(-(3 * DAY + 60_000));
    expect(swept.closed).toBeGreaterThanOrEqual(1);
    const states = await t.db.select({ id: tickets.publicId, status: tickets.status, reason: tickets.closeReason }).from(tickets);
    const of = (id: string) => states.find((s) => s.id === id)!;
    expect(of(silent)).toMatchObject({ status: "closed", reason: "no_response" });
    expect(of(reworked).status).toBe("resolved");
    expect(of(optedOut).status).toBe("resolved");
  });
});

describe("AC-22 팀별 OLA", () => {
  it("팀 인계는 구간을 나누고, 같은 팀 안의 담당자 변경은 구간을 만들지 않는다", async () => {
    const set = await admin.call(putOlaPolicies, "PUT", "/x", {
      body: {
        items: [
          { teamId: team["지원팀"], targetMinutes: 60, isActive: true },
          { teamId: team["개발팀"], targetMinutes: 240, isActive: true },
        ],
      },
    });
    expect(set.status).toBe(200);
    expect((await admin.call(getOlaPolicies, "GET", "/x")).body.items).toHaveLength(2);

    const id = await incident(custA, "OLA 건");
    const deadlinesBefore = (await agent.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.sla ?? null;
    expect((await patch(id, { teamId: team["지원팀"], assigneeId: u.agent.publicId })).status).toBe(200);
    expect((await patch(id, { assigneeId: u.agent2.publicId })).status).toBe(200);
    let ola = await agent.call(getOla, "GET", "/x", { params: { ticketId: id } });
    expect(ola.body.spans).toHaveLength(1);
    expect(ola.body.spans[0]).toMatchObject({ team: { name: "지원팀" }, endedAt: null, targetMinutes: 60, state: "running" });

    expect(new Date(ola.body.spans[0].dueAt).getTime()).toBeGreaterThan(new Date(ola.body.spans[0].startedAt).getTime());
    // 지원팀 기한을 넘긴 뒤 개발팀으로 인계한다. 업무시간과 무관하게 지원팀 구간의 기한을 과거로 당겨 초과를 만든다.
    const { olaSpans } = await import("@/server/db/schema");
    await t.db.update(olaSpans).set({ dueAt: new Date(t.app.now().getTime() - 60_000) }).where(eq(olaSpans.ticketId, await internalId(id)));
    expect((await patch(id, { teamId: team["개발팀"], assigneeId: u.dev.publicId })).status).toBe(200);
    ola = await agent.call(getOla, "GET", "/x", { params: { ticketId: id } });
    expect(ola.body.spans).toHaveLength(2);
    expect(ola.body.spans[0]).toMatchObject({ team: { name: "지원팀" }, endReason: "handoff", state: "breached" });
    expect(ola.body.spans[1]).toMatchObject({ team: { name: "개발팀" }, endedAt: null, targetMinutes: 240, state: "running" });
    expect(ola.body.spans[1].dueAt).not.toBeNull();
    // 고객 SLA는 팀 인계와 별개로 그대로다.
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.sla ?? null).toEqual(deadlinesBefore);
    expect((await custA.call(getOla, "GET", "/x", { params: { ticketId: id } })).status).toBe(403);

    // 해결하면 진행 중 구간을 닫는다.
    expect((await move(dev, id, "start")).status).toBe(200);
    expect((await move(dev, id, "resolve", "해결")).status).toBe(200);
    ola = await agent.call(getOla, "GET", "/x", { params: { ticketId: id } });
    expect(ola.body.spans[1].endReason).toBe("resolved");
  });
});

describe("AC-23 서비스 요청 사전 승인", () => {
  const accessRequest = (title = "권한을 주세요") => submit(custA, { type: "service_request", subtype: "access_grant", title, body: "관리 화면 권한" });
  const state = async (c: C, id: string) => (await c.call(getApproval, "GET", "/x", { params: { ticketId: id } })).body;
  const decideAs = async (c: C, id: string, body: Record<string, unknown>) => {
    const requestId = (await state(agent, id)).requests[0].id;
    return c.call(decide, "POST", "/x", { params: { ticketId: id }, body: { requestId, ...body } });
  };

  beforeAll(async () => {
    const set = await admin.call(putApprovalPolicies, "PUT", "/x", { body: { items: [{ subtype: "access_grant", approverId: u.approver.publicId, isActive: true }] } });
    expect(set.status).toBe(200);
    expect((await admin.call(getApprovalPolicies, "GET", "/x")).body.items[0]).toMatchObject({ subtype: { code: "access_grant" }, approver: { name: "approver" } });
  });

  it("승인 전에는 처리·이관이 막히고, 거절 뒤 보완 요청을 승인받아 처리한다", async () => {
    const id = await accessRequest();
    const pending = await state(agent, id);
    expect(pending).toMatchObject({ required: true, state: "pending", ticket: { subtype: { code: "access_grant" } } });
    const told = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.approver.id), eq(notifications.kind, "approval_requested")));
    expect(told.length).toBeGreaterThan(0);

    expect((await move(agent, id, "start")).body.error.code).toBe("APPROVAL_REQUIRED");
    const transfer = await agent.call(preview, "POST", "/x", { params: { ticketId: id }, body: { expectedVersion: await version(id), title: "권한", summary: "요약" } });
    expect(transfer.body.error.code).toBe("APPROVAL_REQUIRED");
    expect((await agent.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.can).not.toContain("start");

    // 지정 승인자가 아니면 판단할 수 없다. 고객은 승인 상태를 볼 수 없다.
    expect((await decideAs(agent, id, { decision: "approve" })).status).toBe(403);
    expect((await decideAs(admin, id, { decision: "approve" })).status).toBe(403);
    expect((await custA.call(getApproval, "GET", "/x", { params: { ticketId: id } })).status).toBe(403);
    expect((await custA.call(getTicket, "GET", "/x", { params: { ticketId: id } })).body.can).not.toContain("view_approval");
    expect((await state(approver, id)).canDecide).toBe(true);

    expect((await decideAs(approver, id, { decision: "reject" })).body.error.fields).toEqual([{ field: "reason", code: "REQUIRED" }]);
    const rejected = await decideAs(approver, id, { decision: "reject", reason: "업무 사유가 없습니다" });
    expect(rejected.body.state).toBe("rejected");
    expect((await move(agent, id, "start")).body.error.code).toBe("APPROVAL_REQUIRED");
    const audit = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "ticket.approval_rejected"));
    expect(audit[0].after).toMatchObject({ reason: "업무 사유가 없습니다" });

    expect((await state(agent, id)).canRequest).toBe(true);
    const again = await agent.call(reRequest, "POST", "/x", { params: { ticketId: id }, body: { summary: "팀장 확인을 받았습니다" } });
    expect(again.status).toBe(201);
    expect(again.body.state).toBe("pending");
    expect(again.body.requests).toHaveLength(2);
    expect((await agent.call(reRequest, "POST", "/x", { params: { ticketId: id }, body: { summary: "또" } })).body.error.fields).toEqual([{ field: "approval", code: "NOT_ALLOWED" }]);

    expect((await decideAs(approver, id, { decision: "approve" })).body.state).toBe("approved");
    expect((await move(agent, id, "start")).status).toBe(200);
  });

  it("거절된 요청은 승인 거절 사유로 종료한다", async () => {
    const id = await accessRequest("종료할 요청");
    await decideAs(approver, id, { decision: "reject", reason: "대상이 아닙니다" });
    const closed = await disposeAs(admin, id, { reason: "approval_rejected", customerMessage: "승인되지 않아 종료합니다." });
    expect(closed.body.ticket.status).toBe("closed");
  });

  it("승인 정책이 없는 세부 유형은 승인을 거치지 않고, 대기 중 세부 유형을 바꿔도 대기는 유지된다", async () => {
    const inquiry = await submit(custA, { type: "service_request", subtype: "inquiry", title: "문의", body: "확인 부탁" });
    expect((await state(agent, inquiry)).state).toBe("none");
    expect((await move(agent, inquiry, "start")).status).toBe(200);

    const id = await accessRequest("세부 유형 변경");
    expect((await patch(id, { subtype: "inquiry" })).status).toBe(200);
    expect((await state(agent, id)).state).toBe("pending");
    expect((await move(agent, id, "start")).body.error.code).toBe("APPROVAL_REQUIRED");
  });

  it("기한(3영업일)이 지나면 관리자도 판단할 수 있다", async () => {
    const id = await accessRequest("기한 초과");
    const requestId = (await state(agent, id)).requests[0].id;
    expect((await state(admin, id)).canDecide).toBe(false);
    // 기한을 지난 것으로 만든다(세션 만료를 피하려고 시계 대신 기한을 옮긴다).
    const { approvalRequests } = await import("@/server/db/schema");
    const [row] = await t.db.select().from(approvalRequests).where(eq(approvalRequests.publicId, requestId));
    expect(row.dueAt.getTime() - row.requestedAt.getTime()).toBeGreaterThanOrEqual(3 * DAY - DAY);
    await t.db.update(approvalRequests).set({ dueAt: new Date(t.app.now().getTime() - 60_000) }).where(eq(approvalRequests.id, row.id));
    expect((await state(admin, id)).canDecide).toBe(true);
    const approved = await admin.call(decide, "POST", "/x", { params: { ticketId: id }, body: { requestId, decision: "approve" } });
    expect(approved.status).toBe(200);
    expect(approved.body.state).toBe("approved");
  });

  it("지정된 고객사 관리자에게만 티켓 상세에서 승인 화면을 안내한다", async () => {
    const policy = await admin.call(putApprovalPolicies, "PUT", "/x", {
      body: { items: [{ subtype: "access_grant", approverId: u.customerApprover.publicId, isActive: true }] },
    });
    expect(policy.status).toBe(200);
    const id = await accessRequest("고객사 관리자 승인");
    const params = { ticketId: id };
    const view = await customerApprover.call(getTicket, "GET", "/x", { params });
    expect(view.status).toBe(200);
    expect(view.body.can).toContain("view_approval");
    expect(await state(customerApprover, id)).toMatchObject({ state: "pending", canDecide: true });
    expect((await custB.call(getTicket, "GET", "/x", { params })).status).toBe(404);
  });
});
