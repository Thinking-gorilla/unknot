import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as listAccounts, PUT as putAccounts } from "@/app/api/v1/admin/github-accounts/route";
import { PUT as allowRepos } from "@/app/api/v1/admin/github/installation/repositories/route";
import { POST as confirmStage } from "@/app/api/v1/cycles/[cycleId]/confirmations/route";
import { POST as confirmScope } from "@/app/api/v1/cycles/[cycleId]/scope/route";
import { PUT as putRelease, DELETE as deleteRelease } from "@/app/api/v1/projects/[projectId]/cycles/[cycleId]/release/route";
import { GET as deployments } from "@/app/api/v1/projects/[projectId]/deployments/route";
import { PUT as putGithubProject } from "@/app/api/v1/projects/[projectId]/github-project/route";
import { PUT as putImport } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/issue-import/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { GET as getTaskIssue, POST as postTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/route";
import { GET as previewTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/preview/route";
import { POST as reconcileTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/reconcile/route";
import { GET as getTask, PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { GET as changeSet } from "@/app/api/v1/tickets/[ticketId]/change-set/route";
import { POST as deploy } from "@/app/api/v1/tickets/[ticketId]/deploy-verifications/route";
import { GET as devEvents } from "@/app/api/v1/tickets/[ticketId]/development-events/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as qa } from "@/app/api/v1/tickets/[ticketId]/qa-results/route";
import { PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import {
  customers,
  deploymentRecords,
  githubInstallations,
  githubRepositories,
  projectItems,
  taskIssueLinks,
  tasks,
  ticketEvents,
  tickets,
  type users,
} from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processProjectItem } from "@/server/services/deployments";
import { processTransfer, processWebhook } from "@/server/services/github";
import { processIssueImport, processTaskIssue } from "@/server/services/task-issues";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";
import { fakeGitHub, WEBHOOK_SECRET, linkRepo } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;
const PASSWORD = "correct horse battery 9";
const INSTALLATION = 88;
const REPO = "acme/shop";
const OTHER = "acme/other";
const SHA = (c: string) => c.repeat(40);
let n = 0;
const key = () => `m8-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.91" });
const agent = client({ ip: "198.51.100.92" });
const opsAgent = client({ ip: "198.51.100.93" });
const customer = client({ ip: "198.51.100.94" });
const u: Record<string, typeof users.$inferSelect> = {};
let projectId = "";
let cycleId = "";
let otherProjectId = "";
let repoId = 0;
let delivery = 0;
let ids = 1000;
/** 이벤트 시각: 부를 때마다 1초씩 늦어진다. */
let clock = Date.now() + 60_000;
const later = () => new Date((clock += 1000)).toISOString();

type C = ReturnType<typeof client>;
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });
const project = (id = projectId) => agent.call(getProject, "GET", "/x", { params: { projectId: id } });

/** 웹훅을 받고 처리한다. 같은 전달 ID를 주면 재전송이다. */
async function hook(event: string, body: Record<string, unknown>, repo = 10, id = `m8-d-${++delivery}`) {
  const raw = JSON.stringify({ installation: { id: INSTALLATION }, repository: { id: repo }, ...body });
  const response = await webhook(
    new Request(`${APP_URL}/api/v1/webhooks/github`, {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`, "x-github-delivery": id, "x-github-event": event },
      body: raw,
    }),
  );
  return { status: response.status, id, result: response.status === 202 ? await processWebhook(t.app, id) : null };
}

const deployment = (o: { sha: string; environment: string; state: string; rollback?: boolean; version?: string; repo?: number; statusId?: number }) =>
  hook(
    "deployment_status",
    {
      action: "created",
      deployment: { id: ++ids, sha: o.sha, ref: o.version ?? "main", environment: o.environment, task: o.rollback ? "rollback" : "deploy", payload: { version: o.version } },
      deployment_status: { id: o.statusId ?? ++ids, state: o.state, environment: o.environment, target_url: "https://ci.test/run", created_at: later() },
    },
    o.repo,
  );

async function startedTicket(title: string) {
  const created = await customer.call(createTicket, "POST", "/api/v1/tickets", {
    body: { type: "bug", title, body: "화면이 멈춥니다.", reproSteps: "1. 접속", expectedResult: "정상 표시" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const patched = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: created.body.id }, body: { expectedVersion: created.body.version, assigneeId: u.agent.publicId, projectId, cycleId } });
  const started = await move(agent, created.body.id, { action: "start", expectedVersion: patched.body.version });
  expect(started.status).toBe(200);
  return started.body as { id: string; version: number };
}

async function codeTicket(title: string) {
  const ticket = await startedTicket(title);
  const p = await agent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title, summary: "원인 확인 필요" } });
  const r = await agent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
  expect(await processTransfer(t.app, r.body.id)).toBe("linked");
  return { id: ticket.id, issueNumber: gh.issues(REPO).at(-1)!.number };
}

async function mergePull(issueNumber: number, prNumber: number, sha: string) {
  gh.setPull(REPO, { number: prNumber, title: `fix #${issueNumber}`, url: `https://github.test/${REPO}/pull/${prNumber}`, state: "merged", draft: false, mergedAt: new Date().toISOString(), mergeCommitSha: sha, closes: [issueNumber] });
  expect((await hook("pull_request", { action: "closed", pull_request: { number: prNumber } })).result).toBe("processed");
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "M8 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m8.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("opsAgent", "agent", { allCustomers: true });
  await make("customer", "customer", { customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [opsAgent, "opsAgent"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m8.test`, password: PASSWORD } })).status).toBe(200);
  }
  gh.installations.set(INSTALLATION, {
    accountLogin: "acme",
    users: ["octo"],
    repos: [
      { repoId: 10, fullName: REPO, isPrivate: true },
      { repoId: 11, fullName: OTHER, isPrivate: true },
    ],
  });
  const [installation] = await t.db.insert(githubInstallations).values({ organizationId: org.id, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.admin.id }).returning();
  const [repo] = await t.db.insert(githubRepositories).values({ organizationId: org.id, installationRef: installation.id, repoId: 10, fullName: REPO, isPrivate: true, allowed: true }).returning();
  const [other] = await t.db.insert(githubRepositories).values({ organizationId: org.id, installationRef: installation.id, repoId: 11, fullName: OTHER, isPrivate: true, allowed: true }).returning();
  repoId = repo.id;
  const created = await agent.call(createProject, "POST", "/x", { body: { name: "쇼핑몰" } });
  projectId = created.body.id;
  await linkRepo(t.db, projectId, repo.id);
  cycleId = (await project()).body.cycle.id;
  const second = await agent.call(createProject, "POST", "/x", { body: { name: "다른 서비스" } });
  otherProjectId = second.body.id;
  await linkRepo(t.db, otherProjectId, other.id);
});
afterAll(t.close);

describe("AC-13 GitHub Project 등록", () => {
  it("이관 이슈는 지정한 Project에 한 번만 등록되고, 일시 오류는 다시 시도한다", async () => {
    const first = await codeTicket("결제 오류");
    const set = await agent.call(putGithubProject, "PUT", "/x", { params: { projectId }, body: { githubProjectId: "PVT_shop" } });
    expect(set.body).toEqual({ githubProjectId: "PVT_shop", queued: 1 });
    expect((await project()).body.githubProjectId).toBe("PVT_shop");
    gh.projectState.mode = "temporary";
    const [item] = await t.db.select().from(projectItems);
    await expect(processProjectItem(t.app, item.id)).rejects.toThrow();
    gh.projectState.mode = "ok";
    expect(await processProjectItem(t.app, item.id)).toBe("registered");
    expect(await processProjectItem(t.app, item.id)).toBe("skipped");
    // 다시 지정해도 같은 이관을 또 등록하지 않는다.
    expect((await agent.call(putGithubProject, "PUT", "/x", { params: { projectId }, body: { githubProjectId: "PVT_shop" } })).body.queued).toBe(0);
    // 지정 뒤 새로 연결된 이관은 자동으로 등록 작업이 생긴다.
    const second = await codeTicket("배송 오류");
    const items = await t.db.select().from(projectItems);
    expect(items).toHaveLength(2);
    expect(await processProjectItem(t.app, items[1].id)).toBe("registered");
    expect(gh.projectItems.size).toBe(2);
    const events = await agent.call(devEvents, "GET", "/x", { params: { ticketId: first.id } });
    expect(events.body.projectItems).toEqual([expect.objectContaining({ githubProjectId: "PVT_shop", status: "registered" })]);
    expect((await customer.call(devEvents, "GET", "/x", { params: { ticketId: second.id } })).status).toBe(403);
  });
});

describe("AC-13 같은 PR의 검사·릴리스·테스트 배포·운영 배포·롤백, 배포 근거 확인", () => {
  let ticket = { id: "", issueNumber: 0 };
  let qaId = "";
  const merge = SHA("b");

  it("검사·릴리스·배포를 환경·결과별로 티켓에 연결하고, 재전송은 한 번만 반영한다", async () => {
    ticket = await codeTicket("장바구니 오류");
    await mergePull(ticket.issueNumber, 21, merge);
    const run = (status: string, at: string, conclusion: string | null = null) =>
      hook("check_run", { action: status === "completed" ? "completed" : "created", check_run: { id: 501, head_sha: SHA("c"), name: "build", status, conclusion, html_url: "https://ci.test/501", pull_requests: [{ number: 21 }], completed_at: at, started_at: at } });
    const early = later();
    await run("in_progress", early);
    await run("completed", later(), "success");
    await run("in_progress", early); // 늦게 온 오래된 이벤트
    gh.contains(REPO, "v1.2.0", [merge]);
    gh.contains(REPO, SHA("d"), [merge]);
    gh.contains(REPO, SHA("e"), [merge]);
    const release = await hook("release", { action: "published", release: { id: 900, tag_name: "v1.2.0", html_url: "https://github.test/r/900", published_at: later() } });
    expect(release.result).toBe("processed");
    expect((await hook("release", { action: "published", release: { id: 900, tag_name: "v1.2.0" } }, 10, release.id)).status).toBe(204);
    await hook("release", { action: "published", release: { id: 900, tag_name: "v1.2.0", published_at: later() } });
    await deployment({ sha: SHA("d"), environment: "staging", state: "success", version: "v1.2.0" });
    await deployment({ sha: SHA("d"), environment: "staging", state: "in_progress", version: "v1.2.0" });
    await hook("deployment_review", { action: "approved", environment: "production", since: later(), workflow_run: { head_sha: SHA("e") } });
    // 다른 PR만 포함된 배포는 이 티켓에 연결되지 않는다.
    await deployment({ sha: SHA("f"), environment: "production", state: "failure", version: "v1.1.9" });

    const view = await agent.call(devEvents, "GET", "/x", { params: { ticketId: ticket.id } });
    expect(view.body.checks).toEqual([expect.objectContaining({ prNumber: 21, name: "build", status: "completed", conclusion: "success" })]);
    const kinds = view.body.records.map((r: { kind: string; environment: string | null; result: string; isProduction: boolean }) => `${r.kind}:${r.environment}:${r.result}:${r.isProduction}`);
    expect(kinds.sort()).toEqual(["approval:production:approved:true", "deployment:staging:success:false", "release:null:published:false"]);
    expect((await t.db.select().from(deploymentRecords).where(eq(deploymentRecords.kind, "release")))).toHaveLength(1);
  });

  it("배포 근거 확인은 운영 성공·변경 집합 포함만 받고, 그 배포가 롤백되면 반영 취소됨이 된다", async () => {
    const before = await agent.call(changeSet, "GET", "/x", { params: { ticketId: ticket.id } });
    const recorded = await agent.call(qa, "POST", "/x", { params: { ticketId: ticket.id }, body: { changeSetVersion: before.body.version, result: "passed", note: "통과" } });
    expect(recorded.status).toBe(201);
    qaId = recorded.body.id;
    const staging = await deployment({ sha: SHA("e"), environment: "staging", state: "success", version: "v1.2.1" });
    expect(staging.result).toBe("processed");
    const prod = await deployment({ sha: SHA("e"), environment: "production", state: "success", version: "v1.2.1" });
    expect(prod.result).toBe("processed");
    const records = await t.db.select().from(deploymentRecords);
    const stagingId = records.find((r) => r.environment === "staging" && r.releaseVersion === "v1.2.1")!.publicId;
    const prodId = records.find((r) => r.environment === "production" && r.result === "success")!.publicId;
    const otherProd = records.find((r) => r.releaseVersion === "v1.1.9")!.publicId;
    expect((await opsAgent.call(deploy, "POST", "/x", { params: { ticketId: ticket.id }, body: { qaResultId: qaId, deploymentId: stagingId, reason: "x" } })).status).toBe(422);
    expect((await opsAgent.call(deploy, "POST", "/x", { params: { ticketId: ticket.id }, body: { qaResultId: qaId, deploymentId: otherProd, reason: "x" } })).status).toBe(422);
    // 배포 근거는 QA 기록자 본인도 남길 수 있다(수동 입력만 다른 사람).
    const ok = await agent.call(deploy, "POST", "/x", { params: { ticketId: ticket.id }, body: { qaResultId: qaId, deploymentId: prodId, reason: "운영 배포 확인" } });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ source: "deployment", versionRef: "v1.2.1", result: "success", deployment: { id: prodId }, rolledBack: false });
    expect((await agent.call(changeSet, "GET", "/x", { params: { ticketId: ticket.id } })).body.ready.deploy).toBe(true);

    const rollback = await deployment({ sha: SHA("d"), environment: "production", state: "success", rollback: true, version: "v1.2.0" });
    expect(rollback.result).toBe("processed");
    const [rolled] = await t.db.select().from(deploymentRecords).where(eq(deploymentRecords.publicId, prodId));
    expect(rolled.rolledBackAt).not.toBeNull();
    expect((await agent.call(changeSet, "GET", "/x", { params: { ticketId: ticket.id } })).body.ready.deploy).toBe(false);
    const [row] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticket.id));
    const events = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, row.id), eq(ticketEvents.kind, "deployment_rolled_back")));
    expect(events).toHaveLength(1);
    const view = await agent.call(devEvents, "GET", "/x", { params: { ticketId: ticket.id } });
    expect(view.body.records.find((r: { id: string }) => r.id === prodId).rolledBackAt).not.toBeNull();
    expect(view.body.records.some((r: { kind: string; result: string }) => r.kind === "rollback" && r.result === "success")).toBe(true);
    // 롤백된 배포는 근거로 쓸 수 없다.
    expect((await agent.call(deploy, "POST", "/x", { params: { ticketId: ticket.id }, body: { qaResultId: qaId, deploymentId: prodId, reason: "x" } })).status).toBe(422);
  });
});

describe("AC-25 티켓 없는 주기의 운영 반영 근거", () => {
  let cycle = "";
  const prodOf = async (version: string) => (await t.db.select().from(deploymentRecords).where(and(eq(deploymentRecords.releaseVersion, version), eq(deploymentRecords.kind, "deployment"))))[0];

  it("테스트·실패·다른 프로젝트 기록은 지정할 수 없고, 운영 성공을 지정하면 단계가 넘어가며 롤백되면 되돌아간다", async () => {
    cycle = (await project(otherProjectId)).body.cycle.id;
    await agent.call(confirmScope, "POST", "/x", { params: { cycleId: cycle }, body: { reason: "범위 확정" } });
    const task = await agent.call(createTask, "POST", "/x", { params: { projectId: otherProjectId }, body: { title: "신규 화면", status: "done", progress: 100, cycleId: cycle }, headers: { "idempotency-key": key() } });
    expect(task.status).toBe(201);
    expect((await agent.call(confirmStage, "POST", "/x", { params: { cycleId: cycle }, body: { stage: "qa", reason: "내부 QA 통과" } })).status).toBe(200);
    let view = await project(otherProjectId);
    expect(view.body.cycle.stage).toBe("release");
    // 저장소가 있는 프로젝트는 운영 배포 단계를 수동 근거로 넘기지 않는다.
    expect((await agent.call(confirmStage, "POST", "/x", { params: { cycleId: cycle }, body: { stage: "release", reason: "x" } })).status).toBe(409);

    await deployment({ sha: SHA("1"), environment: "staging", state: "success", version: "o-1.0", repo: 11 });
    await deployment({ sha: SHA("2"), environment: "production", state: "failure", version: "o-1.1", repo: 11 });
    await deployment({ sha: SHA("3"), environment: "production", state: "success", version: "o-1.2", repo: 11 });
    const list = await agent.call(deployments, "GET", `/api/v1/projects/${otherProjectId}/deployments`, { params: { projectId: otherProjectId } });
    expect(list.body.items.map((i: { version: string }) => i.version)).toEqual(["o-1.2", "o-1.1", "o-1.0"]);
    const onlyProd = await agent.call(deployments, "GET", `/api/v1/projects/${otherProjectId}/deployments?environment=production&result=success`, { params: { projectId: otherProjectId } });
    expect(onlyProd.body.items).toHaveLength(1);

    const designate = (deploymentId: string) => agent.call(putRelease, "PUT", "/x", { params: { projectId: otherProjectId, cycleId: cycle }, body: { deploymentId } });
    expect((await designate((await prodOf("o-1.0")).publicId)).status).toBe(422);
    expect((await designate((await prodOf("o-1.1")).publicId)).status).toBe(422);
    expect((await designate((await prodOf("v1.1.9")).publicId)).status).toBe(422); // 다른 프로젝트 저장소
    const ok = await designate((await prodOf("o-1.2")).publicId);
    expect(ok.status).toBe(200);
    expect(ok.body.cycle.release).toMatchObject({ valid: true, deployment: { version: "o-1.2" }, setBy: { name: "agent" } });
    expect(ok.body.cycle.stage).toBe("notice");
    const listed = await agent.call(deployments, "GET", `/api/v1/projects/${otherProjectId}/deployments?environment=production&result=success`, { params: { projectId: otherProjectId } });
    expect(listed.body.items[0].designatedCycles).toEqual([{ id: cycle, number: 1 }]);

    await deployment({ sha: SHA("1"), environment: "production", state: "success", rollback: true, version: "o-1.0", repo: 11 });
    view = await project(otherProjectId);
    expect(view.body.cycle.release.valid).toBe(false);
    expect(view.body.cycle.stage).toBe("release");
    expect((await agent.call(deleteRelease, "DELETE", "/x", { params: { projectId: otherProjectId, cycleId: cycle } })).body.cycle.release).toBeNull();
  });

  it("코드 변경 티켓이 있는 주기의 지정은 참고 기록이고, 티켓별 운영 반영 전에는 단계가 넘어가지 않는다", async () => {
    await agent.call(confirmScope, "POST", "/x", { params: { cycleId }, body: { reason: "범위 확정" } });
    await agent.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "작업", status: "done", progress: 100, cycleId }, headers: { "idempotency-key": key() } });
    await deployment({ sha: SHA("9"), environment: "production", state: "success", version: "v2.0.0" });
    const ok = await agent.call(putRelease, "PUT", "/x", { params: { projectId, cycleId }, body: { deploymentId: (await prodOf("v2.0.0")).publicId } });
    expect(ok.status).toBe(200);
    expect(ok.body.cycle.release.valid).toBe(true);
    expect(["qa", "release"]).toContain(ok.body.cycle.stage);
    expect(ok.body.cycle.checks.codeTickets).toBeGreaterThan(0);
  });
});

describe("AC-24 작업과 GitHub 이슈", () => {
  let taskId = "";

  it("작업에서 이슈 만들기를 동시에 두 번 확정해도 이슈는 하나다. 응답 유실은 대조로 연결한다", async () => {
    const task = await agent.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "결제 모듈 개선", description: "PG 교체" }, headers: { "idempotency-key": key() } });
    taskId = task.body.id;
    const p = await agent.call(previewTaskIssue, "GET", "/x", { params: { taskId } });
    expect(p.body).toMatchObject({ repository: { fullName: REPO }, title: "결제 모듈 개선" });
    const before = gh.state.created;
    const [a, b] = await Promise.all([
      agent.call(postTaskIssue, "POST", "/x", { params: { taskId }, body: { title: p.body.title, body: p.body.body } }),
      agent.call(postTaskIssue, "POST", "/x", { params: { taskId }, body: { title: p.body.title, body: p.body.body } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 202]);
    expect(a.body.id).toBe(b.body.id);
    expect(await processTaskIssue(t.app, a.body.id)).toBe("linked");
    expect(gh.state.created).toBe(before + 1);
    expect((await agent.call(getTask, "GET", "/x", { params: { taskId } })).body.github).toMatchObject({ status: "linked", issueState: "open" });

    const lost = await agent.call(createTask, "POST", "/x", { params: { projectId }, body: { title: "응답 유실 작업" }, headers: { "idempotency-key": key() } });
    const req = await agent.call(postTaskIssue, "POST", "/x", { params: { taskId: lost.body.id }, body: { title: "응답 유실 작업", body: "" } });
    gh.state.createMode = "lost";
    expect(await processTaskIssue(t.app, req.body.id)).toBe("needs_review");
    gh.state.createMode = "ok";
    const reconciled = await agent.call(reconcileTaskIssue, "POST", "/x", { params: { taskId: lost.body.id } });
    expect(reconciled.body).toMatchObject({ status: "linked" });
    expect(gh.state.created).toBe(before + 2);
  });

  it("연결된 작업의 제목·완료 전환은 unknot에서 바꿀 수 없고, 닫힘·다시 열림·담당자는 GitHub를 따른다", async () => {
    const current = await agent.call(getTask, "GET", "/x", { params: { taskId } });
    expect((await agent.call(patchTask, "PATCH", "/x", { params: { taskId }, body: { expectedVersion: current.body.version, title: "새 제목" } })).status).toBe(422);
    expect((await agent.call(patchTask, "PATCH", "/x", { params: { taskId }, body: { expectedVersion: current.body.version, status: "done" } })).status).toBe(422);
    expect((await agent.call(patchTask, "PATCH", "/x", { params: { taskId }, body: { expectedVersion: current.body.version, progress: 30 } })).status).toBe(200);

    expect((await admin.call(putAccounts, "PUT", "/x", { body: { items: [{ login: "OctoCat", userId: u.opsAgent.publicId }] } })).status).toBe(200);
    expect((await admin.call(listAccounts, "GET", "/x")).body).toEqual([{ login: "octocat", user: { id: u.opsAgent.publicId, name: "opsAgent" } }]);
    const [link] = await t.db.select().from(taskIssueLinks).where(eq(taskIssueLinks.publicId, (await agent.call(getTaskIssue, "GET", "/x", { params: { taskId } })).body.id));
    const issue = gh.issues(REPO).find((i) => i.number === link.issueNumber)!;
    Object.assign(issue, { title: "결제 모듈 개선(PG)", state: "closed", assignees: ["octocat"] });
    expect((await hook("issues", { action: "closed", issue: { number: issue.number } })).result).toBe("processed");
    let task = (await agent.call(getTask, "GET", "/x", { params: { taskId } })).body;
    expect(task).toMatchObject({ title: "결제 모듈 개선(PG)", status: "done", progress: 100, assignee: { name: "opsAgent" } });
    Object.assign(issue, { state: "open", assignees: ["ghost"] });
    await hook("issues", { action: "reopened", issue: { number: issue.number } });
    task = (await agent.call(getTask, "GET", "/x", { params: { taskId } })).body;
    expect(task).toMatchObject({ status: "in_progress", assignee: null });
    expect((await agent.call(getTaskIssue, "GET", "/x", { params: { taskId } })).body.assignee).toEqual({ login: "ghost", user: null });
  });

  it("개발 중에는 GitHub가 이슈를 닫아도 검증과 리뷰, QA를 건너뛰지 않는다", async () => {
    const params = { taskId };
    const task = (await agent.call(getTask, "GET", "/x", { params })).body;
    const work = { kind: "change", sha: "a".repeat(40), repo: REPO, note: "결제 모듈 개선" };
    expect((await agent.call(patchTask, "PATCH", "/x", { params, body: { expectedVersion: task.version, work } })).status).toBe(200);
    const issue = gh.issues(REPO).find((i) => i.number === task.github.issueNumber)!;
    issue.state = "closed";
    await hook("issues", { action: "closed", issue: { number: issue.number } });
    const current = (await agent.call(getTask, "GET", "/x", { params })).body;
    expect(current.github.issueState).toBe("closed");
    expect(current.status).toBe("in_progress");
    expect(current.work.missing.join()).toContain("코드 검증");
  });

  it("라벨 범위 가져오기는 범위 안 이슈만 할 일 작업으로 한 번 만들고, PR·범위 밖·이관 이슈는 빼다", async () => {
    const inScope = gh.addIssue(REPO, "범위 안 이슈");
    inScope.labels = ["unknot"];
    gh.addIssue(REPO, "범위 밖 이슈");
    const pr = gh.addIssue(REPO, "PR");
    Object.assign(pr, { labels: ["unknot"], isPull: true });
    // 이관으로 만든 이슈에 같은 라벨을 붙인다.
    const transferIssue = gh.issues(REPO).find((i) => i.byApp && i.body?.includes("unknot:transfer"))!;
    transferIssue.labels = ["unknot"];
    const repositoryId = (await t.db.select().from(githubRepositories).where(eq(githubRepositories.id, repoId)))[0].publicId;
    expect((await agent.call(putImport, "PUT", "/x", { params: { projectId, repositoryId }, body: { mode: "label", value: "unknot" } })).status).toBe(202);
    expect((await agent.call(putImport, "PUT", "/x", { params: { projectId, repositoryId }, body: { mode: "label" } })).status).toBe(422);
    expect(await processIssueImport(t.app, projectId)).toBe(1);
    expect(await processIssueImport(t.app, projectId)).toBe(0);
    const [imported] = await t.db.select().from(taskIssueLinks).where(and(eq(taskIssueLinks.origin, "imported"), eq(taskIssueLinks.issueNumber, inScope.number)));
    const [task] = await t.db.select().from(tasks).where(eq(tasks.id, imported.taskId));
    expect(task).toMatchObject({ title: "범위 안 이슈", status: "todo", cycleId: null });

    const fresh = gh.addIssue(REPO, "새로 라벨 붙은 이슈");
    fresh.labels = ["unknot"];
    const sent = await hook("issues", { action: "labeled", issue: { number: fresh.number } });
    expect(sent.result).toBe("processed");
    expect((await hook("issues", { action: "labeled", issue: { number: fresh.number } }, 10, sent.id)).status).toBe(204);
    await hook("issues", { action: "edited", issue: { number: fresh.number } });
    const outside = gh.addIssue(REPO, "라벨 없는 새 이슈");
    expect((await hook("issues", { action: "opened", issue: { number: outside.number } })).result).toBe("ignored");
    const links = await t.db.select().from(taskIssueLinks).where(eq(taskIssueLinks.origin, "imported"));
    expect(links.map((l) => l.issueNumber).sort()).toEqual([inScope.number, fresh.number].sort());
  });

  it("저장소 허용을 해제하면 동기화를 멈추고 사유가 보이며, 다시 허용하면 현재 값으로 맞춘다", async () => {
    const link = (await agent.call(getTaskIssue, "GET", "/x", { params: { taskId } })).body;
    await t.db.update(githubRepositories).set({ allowed: false }).where(eq(githubRepositories.id, repoId));
    const issue = gh.issues(REPO).find((i) => i.number === link.issueNumber)!;
    issue.title = "철회 중 바뀐 제목";
    await hook("issues", { action: "edited", issue: { number: issue.number } });
    expect((await agent.call(getTask, "GET", "/x", { params: { taskId } })).body.title).not.toBe("철회 중 바뀐 제목");
    expect((await agent.call(getTaskIssue, "GET", "/x", { params: { taskId } })).body.syncPausedReason).toBeTruthy();

    const [installation] = await t.db.select().from(githubInstallations);
    const repos = await t.db.select().from(githubRepositories);
    const allowed = await admin.call(allowRepos, "PUT", "/x", { body: { settingsVersion: installation.settingsVersion, repositoryIds: repos.map((r) => r.publicId) } });
    expect(allowed.status).toBe(200);
    expect((await agent.call(getTask, "GET", "/x", { params: { taskId } })).body.title).toBe("철회 중 바뀐 제목");
    expect((await agent.call(getTaskIssue, "GET", "/x", { params: { taskId } })).body.syncPausedReason).toBeNull();
  });
});
