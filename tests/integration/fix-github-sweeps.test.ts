import { createHmac } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as reconcileTask } from "@/app/api/v1/tasks/[taskId]/github-issue/reconcile/route";
import { GET as getTaskIssue, POST as postTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/route";
import { POST as reconcile } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/reconcile/route";
import { GET as getTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import {
  checkRuns,
  customers,
  deploymentRecords,
  deploymentTicketLinks,
  githubInstallations,
  githubRepositories,
  githubTransfers,
  pullRequestLinks,
  taskIssueLinks,
  tickets,
  type users,
} from "@/server/db/schema";
import { GitHubError } from "@/server/integrations/github";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { CHECK_RUN_RETENTION_DAYS, cleanupCheckRuns } from "@/server/services/deployments";
import { processTransfer, processWebhook, sweepStaleTransfers } from "@/server/services/github";
import { processTaskIssue, sweepStaleTaskIssues } from "@/server/services/task-issues";
import { GITHUB_STALE_QUEUE, startWorker } from "@/worker/runtime";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_URL } from "../helpers/db";
import { fakeGitHub, linkRepo, WEBHOOK_SECRET } from "../helpers/github";

/** GitHub 연동의 수정 사항: 멈춘 이관 정리, 배포 비교 횟수, 검사 기록 보존, 정리 작업 등록. */
const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;
const PASSWORD = "correct horse battery 9";
const INSTALLATION = 771;
const REPO = "acme/sweep";
const MINUTE = 60_000;
const DAY = 86_400_000;
const SHA = (c: string) => c.repeat(40);
const agent = client({ ip: "198.51.100.131" });
const customer = client({ ip: "198.51.100.132" });
const u: Record<string, typeof users.$inferSelect> = {};
let projectId = "";
let cycleId = "";
let repoId = 0;
let n = 0;
let ids = 5000;
let clock = Date.now();
const key = () => `sweep-gh-${++n}-${Date.now()}`;

async function queuedTransfer(title: string) {
  const created = await customer.call(createTicket, "POST", "/x", {
    body: { type: "bug", title, body: "화면이 멈춥니다.", reproSteps: "1. 접속", expectedResult: "정상 표시" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const ticketId = created.body.id as string;
  const patched = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId }, body: { expectedVersion: created.body.version, assigneeId: u.agent.publicId, projectId, cycleId } });
  const p = await agent.call(preview, "POST", "/x", { params: { ticketId }, body: { expectedVersion: patched.body.version, title, summary: "원인 확인 필요" } });
  const requested = await agent.call(requestTransfer, "POST", "/x", { params: { ticketId }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
  expect(requested.status, JSON.stringify(requested.body)).toBe(202);
  return { ticketId, transferId: requested.body.id as string };
}
const transferRow = async (publicId: string) => (await t.db.select().from(githubTransfers).where(eq(githubTransfers.publicId, publicId)))[0];
const linkRow = async (publicId: string) => (await t.db.select().from(taskIssueLinks).where(eq(taskIssueLinks.publicId, publicId)))[0];
/** 워커가 GitHub 호출 도중 멈춘 상태를 만든다. */
const stuck = (minutesAgo: number) => ({ status: "in_progress" as const, attempts: 1, lastAttemptAt: new Date(Date.now() - minutesAgo * MINUTE) });

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "GitHub 정리 시험 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  u.agent = await createHumanUser(t.db, { organizationId: org.id, email: "agent@ghs.test", name: "담당자", password: PASSWORD, role: "agent", allCustomers: true });
  u.customer = await createHumanUser(t.db, { organizationId: org.id, email: "customer@ghs.test", name: "고객", password: PASSWORD, role: "customer", customerId: a.id });
  for (const [c, k] of [[agent, "agent"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/x", { body: { email: `${k}@ghs.test`, password: PASSWORD } })).status).toBe(200);
  }
  gh.installations.set(INSTALLATION, { accountLogin: "acme", users: ["octo"], repos: [{ repoId: 71, fullName: REPO, isPrivate: true }] });
  const [installation] = await t.db.insert(githubInstallations).values({ organizationId: org.id, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.agent.id }).returning();
  const [repo] = await t.db.insert(githubRepositories).values({ organizationId: org.id, installationRef: installation.id, repoId: 71, fullName: REPO, isPrivate: true, allowed: true }).returning();
  repoId = repo.id;
  const created = await agent.call(createProject, "POST", "/x", { body: { name: "정리 대상" } });
  projectId = created.body.id;
  await linkRepo(t.db, projectId, repo.id);
  cycleId = (await agent.call(getProject, "GET", "/x", { params: { projectId } })).body.cycle.id;
});
afterEach(() => vi.restoreAllMocks());
afterAll(t.close);

describe("처리 도중 멈춘 이관과 작업 이슈", () => {
  it("15분 넘게 진행 중인 이관만 확인 필요로 넘기고, 대조하면 이미 만들어진 이슈에 연결된다", async () => {
    const old = await queuedTransfer("멈춘 이관");
    const recent = await queuedTransfer("진행 중인 이관");
    // 이슈는 만들어졌지만 결과를 저장하기 전에 워커가 멈췄다.
    const row = await transferRow(old.transferId);
    await gh.client.createIssue(INSTALLATION, REPO, { title: row.title, body: row.body });
    await t.db.update(githubTransfers).set(stuck(16)).where(eq(githubTransfers.publicId, old.transferId));
    await t.db.update(githubTransfers).set(stuck(14)).where(eq(githubTransfers.publicId, recent.transferId));
    // 큐가 다시 불러도 진행 중이면 건너뛴다. 그래서 정리가 필요하다.
    expect(await processTransfer(t.app, old.transferId)).toBe("skipped");

    expect(await sweepStaleTransfers(t.app)).toEqual({ moved: 1 });
    expect(await transferRow(recent.transferId)).toMatchObject({ status: "in_progress", errorKind: null });
    const view = await agent.call(getTransfer, "GET", "/x", { params: old });
    expect(view.body).toMatchObject({ status: "needs_review", errorKind: "unknown", can: ["reconcile"] });
    expect(await sweepStaleTransfers(t.app)).toEqual({ moved: 0 });

    const made = gh.state.created;
    const done = await agent.call(reconcile, "POST", "/x", { params: old });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "linked", linkKind: "reconciled" });
    expect(gh.state.created).toBe(made);
  });

  it("작업 이슈도 같은 규칙으로 넘기고 대조할 수 있다", async () => {
    const request = async (title: string) => {
      const task = await agent.call(createTask, "POST", "/x", { params: { projectId }, body: { title }, headers: { "idempotency-key": key() } });
      expect(task.status).toBe(201);
      const issue = await agent.call(postTaskIssue, "POST", "/x", { params: { taskId: task.body.id }, body: { title, body: "본문" } });
      expect(issue.status).toBe(202);
      return { taskId: task.body.id as string, linkId: issue.body.id as string };
    };
    const old = await request("멈춘 작업 이슈");
    const recent = await request("진행 중인 작업 이슈");
    const row = await linkRow(old.linkId);
    await gh.client.createIssue(INSTALLATION, REPO, { title: row.title!, body: row.body! });
    await t.db.update(taskIssueLinks).set(stuck(16)).where(eq(taskIssueLinks.publicId, old.linkId));
    await t.db.update(taskIssueLinks).set(stuck(14)).where(eq(taskIssueLinks.publicId, recent.linkId));
    expect(await processTaskIssue(t.app, old.linkId)).toBe("skipped");

    expect(await sweepStaleTaskIssues(t.app)).toEqual({ moved: 1 });
    expect(await linkRow(recent.linkId)).toMatchObject({ status: "in_progress", errorKind: null });
    expect((await agent.call(getTaskIssue, "GET", "/x", { params: { taskId: old.taskId } })).body).toMatchObject({ status: "needs_review", error: { kind: "unknown" } });

    const made = gh.state.created;
    const done = await agent.call(reconcileTask, "POST", "/x", { params: { taskId: old.taskId } });
    expect(done.body).toMatchObject({ status: "linked" });
    expect(gh.state.created).toBe(made);
  });
});

describe("배포에 포함된 PR 비교", () => {
  const hook = async (event: string, body: Record<string, unknown>) => {
    const raw = JSON.stringify({ installation: { id: INSTALLATION }, repository: { id: 71 }, ...body });
    const id = `ghs-d-${++ids}`;
    const response = await webhook(
      new Request(`${APP_URL}/api/v1/webhooks/github`, {
        method: "POST",
        headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`, "x-github-delivery": id, "x-github-event": event },
        body: raw,
      }),
    );
    expect(response.status).toBe(202);
    expect(await processWebhook(t.app, id)).toBe("processed");
  };
  async function mergePull(issueNumber: number, number: number, sha: string) {
    gh.setPull(REPO, { number, title: `fix #${issueNumber}`, url: `https://github.test/${REPO}/pull/${number}`, state: "merged", draft: false, mergedAt: new Date().toISOString(), mergeCommitSha: sha, closes: [issueNumber] });
    await hook("pull_request", { action: "closed", pull_request: { number } });
  }
  async function mergedTicket(title: string, number: number, sha: string) {
    const { ticketId, transferId } = await queuedTransfer(title);
    expect(await processTransfer(t.app, transferId)).toBe("linked");
    const { issueNumber } = await transferRow(transferId);
    await mergePull(issueNumber!, number, sha);
    return { ticketId, issueNumber: issueNumber! };
  }
  /** 운영 배포 성공 웹훅을 처리하고, 비교한 base 커밋과 연결된 티켓을 돌려준다. */
  async function deploy(sha: string, version: string) {
    const compare = vi.spyOn(gh.client, "compareCommits");
    await hook("deployment_status", {
      action: "created",
      deployment: { id: ++ids, sha, ref: version, environment: "production", task: "deploy", payload: { version } },
      deployment_status: { id: ++ids, state: "success", environment: "production", created_at: new Date((clock += 1000)).toISOString() },
    });
    const compared = compare.mock.calls.map(([, , base]) => base);
    compare.mockRestore();
    const linked = await t.db
      .select({ id: tickets.publicId })
      .from(deploymentTicketLinks)
      .innerJoin(deploymentRecords, eq(deploymentRecords.id, deploymentTicketLinks.deploymentRecordId))
      .innerJoin(tickets, eq(tickets.id, deploymentTicketLinks.ticketId))
      .where(eq(deploymentRecords.releaseVersion, version));
    return { compared, linked: linked.map((row) => row.id).sort() };
  }

  it("직전 배포에 들어 있던 PR은 다시 묻지 않고, 그 뒤 병합된 PR은 연결한다. 직전 배포가 들어 있지 않으면 모두 다시 묻는다", async () => {
    const a = await mergedTicket("첫 수정", 1, SHA("a"));
    const b = await mergedTicket("둘째 수정", 2, SHA("b"));
    gh.contains(REPO, SHA("1"), [SHA("a"), SHA("b")]);
    const first = await deploy(SHA("1"), "v1");
    expect(first.compared.sort()).toEqual([SHA("a"), SHA("b")]);
    expect(first.linked).toEqual([a.ticketId, b.ticketId].sort());

    const c = await mergedTicket("셋째 수정", 3, SHA("c"));
    gh.contains(REPO, SHA("2"), [SHA("1"), SHA("a"), SHA("b"), SHA("c")]);
    const second = await deploy(SHA("2"), "v2");
    expect(second.compared).toEqual([SHA("1"), SHA("c")]);
    expect(second.linked).toEqual([a.ticketId, b.ticketId, c.ticketId].sort());

    // 직전 배포보다 앞선 커밋을 배포한다(직전 배포를 포함하지 않는다).
    gh.contains(REPO, SHA("3"), [SHA("a")]);
    const older = await deploy(SHA("3"), "v3");
    expect(older.compared.sort()).toEqual([SHA("2"), SHA("a"), SHA("b"), SHA("c")]);
    expect(older.linked).toEqual([a.ticketId]);
  });

  it("직전 배포에 들어 있던 PR이 제외됐으면, 그 티켓의 남은 PR로 다시 판정한다", async () => {
    const d = await mergedTicket("PR을 잘못 연결한 티켓", 4, SHA("d"));
    gh.contains(REPO, SHA("4"), [SHA("3"), SHA("d")]);
    expect((await deploy(SHA("4"), "v4")).linked).toContain(d.ticketId);
    await t.db.update(pullRequestLinks).set({ excludedAt: new Date(), excludedBy: u.agent.id, excludeReason: "다른 요청의 PR" }).where(eq(pullRequestLinks.mergeCommitSha, SHA("d")));
    await mergePull(d.issueNumber, 5, SHA("e"));
    // 새 배포에는 남은 PR(e)이 아직 들어 있지 않다.
    gh.contains(REPO, SHA("5"), [SHA("4"), SHA("d")]);
    const next = await deploy(SHA("5"), "v5");
    expect(next.compared).toContain(SHA("e"));
    expect(next.linked).not.toContain(d.ticketId);
  });

  /** 그 base 커밋을 비교할 때만 오류를 낸다. deploy 가 끝나면 원래대로 돌아간다. */
  function failFor(base: string, error: GitHubError) {
    const compare = gh.client.compareCommits;
    vi.spyOn(gh.client, "compareCommits").mockImplementation(async (installationId, fullName, from, head) => {
      if (from === base) throw error;
      return compare(installationId, fullName, from, head);
    });
  }

  it("직전 배포의 커밋이 사라졌으면(404) 배포를 기록하고 병합 PR을 하나씩 비교해 연결한다", async () => {
    const f = await mergedTicket("강제 푸시 뒤 수정", 6, SHA("f"));
    gh.contains(REPO, SHA("6"), [SHA("a"), SHA("f")]);
    failFor(SHA("5"), new GitHubError("rejected", "GitHub 404", 404));
    const next = await deploy(SHA("6"), "v6");
    expect(next.compared[0]).toBe(SHA("5"));
    expect(next.compared.slice(1).sort()).toEqual([SHA("a"), SHA("b"), SHA("c"), SHA("e"), SHA("f")]);
    expect(next.linked).toHaveLength(2);
    expect(next.linked).toContain(f.ticketId);
    expect(await t.db.select().from(deploymentRecords).where(eq(deploymentRecords.releaseVersion, "v6"))).toHaveLength(1);
  });

  it("비교가 일시 오류면 기록하지 않고 던져, 큐가 같은 웹훅을 다시 시도하면 기록한다", async () => {
    const recorded = () => t.db.select().from(deploymentRecords).where(eq(deploymentRecords.releaseVersion, "v7"));
    gh.contains(REPO, SHA("7"), [SHA("6"), SHA("a"), SHA("f")]);
    failFor(SHA("6"), new GitHubError("temporary", "GitHub 503", 503));
    await expect(deploy(SHA("7"), "v7")).rejects.toMatchObject({ kind: "temporary" });
    expect(await recorded()).toHaveLength(0);
    vi.restoreAllMocks();
    expect(await processWebhook(t.app, `ghs-d-${ids}`)).toBe("processed");
    expect(await recorded()).toHaveLength(1);
  });
});

describe("CI 검사 기록 보존", () => {
  it("보존 기간이 지난 기록만 지운다", async () => {
    const now = new Date();
    const run = (checkRunId: number, eventAt: Date) => ({ repositoryId: repoId, checkRunId, headSha: SHA("a"), name: "build", status: "completed" as const, conclusion: "success", eventAt });
    const edge = now.getTime() - CHECK_RUN_RETENTION_DAYS * DAY;
    await t.db.insert(checkRuns).values([run(9001, new Date(edge - MINUTE)), run(9002, new Date(edge + MINUTE)), run(9003, now)]);
    await cleanupCheckRuns(t.db, now);
    const left = await t.db.select({ id: checkRuns.checkRunId }).from(checkRuns).where(inArray(checkRuns.checkRunId, [9001, 9002, 9003]));
    expect(left.map((row) => row.id).sort()).toEqual([9002, 9003]);
  });
});

describe("워커의 멈춘 이관 정리 작업", () => {
  it("5분마다 도는 예약을 등록하고, 작업이 오면 멈춘 이관을 정리한다", async () => {
    const { transferId } = await queuedTransfer("워커가 정리할 이관");
    await t.db.update(githubTransfers).set(stuck(20)).where(eq(githubTransfers.publicId, transferId));
    // 앞선 시험이 남긴 예약이 아니라 이번에 등록한 것인지 본다.
    await t.db.execute(sql`delete from pgboss.schedule where name = ${GITHUB_STALE_QUEUE}`);
    const worker = await startWorker({ connectionString: TEST_URL, buildId: "sweep", workerId: "sweep-worker" });
    try {
      expect(GITHUB_STALE_QUEUE).toBe("github.stale_sweep");
      const schedules = await worker.boss.getSchedules();
      expect(schedules.find((row) => row.name === GITHUB_STALE_QUEUE)).toMatchObject({ cron: "*/5 * * * *" });
      await worker.boss.send(GITHUB_STALE_QUEUE, {});
      await vi.waitFor(async () => expect((await transferRow(transferId)).status).toBe("needs_review"), { timeout: 15_000, interval: 200 });
    } finally {
      await worker.stop();
    }
  });
});
