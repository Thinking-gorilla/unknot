import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as confirmScope } from "@/app/api/v1/cycles/[cycleId]/scope/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { PATCH as patchTask } from "@/app/api/v1/tasks/[taskId]/route";
import { GET as changeSet } from "@/app/api/v1/tickets/[ticketId]/change-set/route";
import { POST as changeItems } from "@/app/api/v1/tickets/[ticketId]/change-set/items/route";
import { POST as deploy } from "@/app/api/v1/tickets/[ticketId]/deploy-verifications/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as qa } from "@/app/api/v1/tickets/[ticketId]/qa-results/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import { apiTokens, customers, githubInstallations, githubRepositories, mailDeliveries, projects, type users } from "@/server/db/schema";
import { randomToken, sha256 } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTransfer, processWebhook } from "@/server/services/github";
import { renderMail } from "@/server/services/mail";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET } from "../helpers/db";
import { fakeGitHub, WEBHOOK_SECRET } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;
const PASSWORD = "correct horse battery 9";
const INSTALLATION = 77;
const REPO = "acme/shop";
const SHA = (c: string) => c.repeat(40);
let n = 0;
const key = () => `m4-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.41" });
const qaAgent = client({ ip: "198.51.100.42" });
const opsAgent = client({ ip: "198.51.100.43" });
const customer = client({ ip: "198.51.100.44" });
const u: Record<string, typeof users.$inferSelect> = {};
let orgId = 0;
let projectId = "";
let cycleId = "";
let delivery = 0;

type C = ReturnType<typeof client>;
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });
const set = (c: C, id: string) => c.call(changeSet, "GET", "/x", { params: { ticketId: id } });
const recordQa = (c: C, id: string, body: object) => c.call(qa, "POST", "/x", { params: { ticketId: id }, body });
const verify = (c: C, id: string, body: object) => c.call(deploy, "POST", "/x", { params: { ticketId: id }, body });

async function newTicket(title: string, withProject = true) {
  const created = await customer.call(createTicket, "POST", "/api/v1/tickets", {
    body: { type: "bug", title, body: "화면이 멈춥니다.", reproSteps: "1. 접속", expectedResult: "정상 표시" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const patched = await qaAgent.call(patchTicket, "PATCH", "/x", {
    params: { ticketId: created.body.id },
    body: { expectedVersion: created.body.version, assigneeId: u.qaAgent.publicId, ...(withProject ? { projectId, cycleId } : {}) },
  });
  expect(patched.status).toBe(200);
  const started = await move(qaAgent, created.body.id, { action: "start", expectedVersion: patched.body.version });
  expect(started.status).toBe(200);
  return started.body as { id: string; version: number };
}

/** 이관해서 이슈를 연결한다. */
async function codeTicket(title: string) {
  const ticket = await newTicket(title);
  const p = await qaAgent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title, summary: "원인 확인 필요" } });
  expect(p.status).toBe(200);
  const r = await qaAgent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
  expect(await processTransfer(t.app, r.body.id)).toBe("linked");
  const issueNumber = gh.issues(REPO).at(-1)!.number;
  return { id: ticket.id, issueNumber };
}

/** PR이 그 이슈를 닫으며 병합됐다는 웹훅을 받아 처리한다. */
async function mergePull(issueNumber: number, prNumber: number, sha = SHA("a")) {
  gh.setPull(REPO, { number: prNumber, title: `fix #${issueNumber}`, url: `https://github.test/${REPO}/pull/${prNumber}`, state: "merged", draft: false, mergedAt: new Date().toISOString(), mergeCommitSha: sha, closes: [issueNumber] });
  const raw = JSON.stringify({ action: "closed", installation: { id: INSTALLATION }, repository: { id: 10 }, pull_request: { number: prNumber } });
  const id = `m4-d-${++delivery}`;
  const response = await webhook(
    new Request(`${APP_URL}/api/v1/webhooks/github`, {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`, "x-github-delivery": id, "x-github-event": "pull_request" },
      body: raw,
    }),
  );
  expect(response.status).toBe(202);
  expect(await processWebhook(t.app, id)).toBe("processed");
}

const verifiedNow = () => new Date().toISOString();

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  orgId = org.id;
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m4.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("qaAgent", "agent", { allCustomers: true });
  await make("opsAgent", "agent", { allCustomers: true });
  await make("customer", "customer", { customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [qaAgent, "qaAgent"], [opsAgent, "opsAgent"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m4.test`, password: PASSWORD } })).status).toBe(200);
  }
  // GitHub 설치와 허용 저장소(M3 흐름은 m3-github 시험이 확인한다).
  gh.installations.set(INSTALLATION, { accountLogin: "acme", users: ["octo"], repos: [{ repoId: 10, fullName: REPO, isPrivate: true }] });
  const [installation] = await t.db.insert(githubInstallations).values({ organizationId: org.id, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.admin.id }).returning();
  const [repo] = await t.db.insert(githubRepositories).values({ organizationId: org.id, installationRef: installation.id, repoId: 10, fullName: REPO, isPrivate: true, allowed: true }).returning();
  const created = await qaAgent.call(createProject, "POST", "/x", { body: { name: "쇼핑몰" } });
  projectId = created.body.id;
  await t.db.update(projects).set({ repositoryId: repo.id }).where(eq(projects.publicId, projectId));
  const project = await qaAgent.call(getProject, "GET", "/x", { params: { projectId } });
  cycleId = project.body.cycle.id;
});
afterAll(t.close);

describe("일반 경로의 해결", () => {
  it("이관 없는 티켓은 해결 안내와 함께 해결하고, 고객용 반영 버전이 고객 화면과 메일에 보인다", async () => {
    const ticket = await newTicket("일반 문의", false);
    expect((await move(qaAgent, ticket.id, { action: "wait", expectedVersion: ticket.version, message: "확인 부탁드립니다", releasedVersion: "1.0" })).status).toBe(422);
    const resolved = await move(qaAgent, ticket.id, { action: "resolve", expectedVersion: ticket.version, message: "설정을 바꿔 해결했습니다.", releasedVersion: "2026.12.1" });
    expect(resolved.status).toBe(200);
    const mine = await detail(customer, ticket.id);
    expect(mine.body.releasedVersion).toBe("2026.12.1");
    expect(mine.body.customerStatus).toBe("resolved");
    const mails = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.kind, "ticket_notice"));
    const notice = mails.find((m) => (m.detail as { kind?: string; ticketId?: string }).kind === "resolved" && (m.detail as { ticketId?: string }).ticketId === ticket.id)!;
    const rendered = await renderMail({ db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async () => undefined }, notice);
    expect(rendered!.text).toContain("반영 버전: 2026.12.1");
    // 일반 경로에는 변경 집합 기록을 할 수 없다.
    expect((await recordQa(qaAgent, ticket.id, { changeSetVersion: 0, result: "passed", note: "확인" })).status).toBe(409);
  });
});

describe("코드 변경 경로", () => {
  let id = "";
  let issueNumber = 0;

  beforeAll(async () => {
    ({ id, issueNumber } = await codeTicket("장바구니 멈춤"));
  });

  it("병합 PR이 없으면 변경 집합이 비어 QA를 기록할 수 없고, 해결은 QA·운영 반영이 빠졌다고 거절한다", async () => {
    const view = await detail(qaAgent, id);
    expect(view.body.development.changeSet).toEqual({ version: 0, items: 0, ready: { qa: false, deploy: false } });
    expect(view.body.can).not.toContain("resolve");
    expect((await set(qaAgent, id)).body).toMatchObject({ resolutionPath: "code_change", version: 0, items: 0, can: ["add_reference"] });
    const empty = await recordQa(qaAgent, id, { changeSetVersion: 0, result: "passed", note: "재현 절차로 확인" });
    expect(empty.status).toBe(422);
    expect(empty.body.error.fields[0].field).toBe("changeSetVersion");
    const blocked = await move(qaAgent, id, { action: "resolve", expectedVersion: view.body.version, message: "고쳤습니다" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({ code: "VERIFICATION_REQUIRED", missing: ["qa", "deploy"] });
    // 고객은 변경 집합을 볼 수 없다.
    expect((await set(customer, id)).status).toBe(403);
  });

  it("PR이 병합되면 버전이 오르고, 그 버전의 QA 통과 뒤 QA한 사람이 아닌 사람이 운영 반영을 확인해야 해결된다", async () => {
    await mergePull(issueNumber, 101);
    const cs = await set(qaAgent, id);
    expect(cs.body).toMatchObject({ version: 1, items: 1, pullRequests: [{ number: 101, mergeCommitSha: SHA("a"), excluded: null }] });
    expect(cs.body.can).toEqual(["add_reference", "record_qa"]);

    expect((await recordQa(qaAgent, id, { changeSetVersion: 0, result: "passed", note: "확인" })).status).toBe(409);
    const failed = await recordQa(qaAgent, id, { changeSetVersion: 1, result: "failed", note: "아직 재현됨" });
    expect(failed.status).toBe(201);
    expect((await verify(opsAgent, id, { qaResultId: failed.body.id, verifiedAt: verifiedNow(), versionRef: "v1", result: "success", evidence: "https://deploy/1", reason: "수동 확인" })).status).toBe(422);

    const passed = await recordQa(qaAgent, id, { changeSetVersion: 1, result: "passed", note: "재현 절차로 확인. 정상", evidenceUrl: "https://qa.test/run/1" });
    expect(passed.body).toMatchObject({ result: "passed", changeSetVersion: 1, current: true, changeSet: { pullRequests: [{ number: 101, mergeCommitSha: SHA("a") }], refs: [] } });
    expect((await detail(qaAgent, id)).body.development.changeSet.ready).toEqual({ qa: true, deploy: false });
    const stillBlocked = await move(qaAgent, id, { action: "resolve", expectedVersion: (await detail(qaAgent, id)).body.version, message: "고쳤습니다" });
    expect(stillBlocked.body.error.missing).toEqual(["deploy"]);

    const deployment = { qaResultId: passed.body.id, versionRef: "2026.12.10", result: "success", evidence: "https://github.test/acme/shop/releases/2026.12.10", reason: "배포 이벤트 연동 전 수동 확인" };
    const self = await verify(qaAgent, id, { ...deployment, verifiedAt: verifiedNow() });
    expect(self.status).toBe(422);
    expect(self.body.error.fields[0].field).toBe("recordedBy");
    const early = await verify(opsAgent, id, { ...deployment, verifiedAt: new Date(Date.now() - 86_400_000).toISOString() });
    expect(early.body.error.fields[0].field).toBe("verifiedAt");
    const ok = await verify(opsAgent, id, { ...deployment, verifiedAt: new Date().toISOString() });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ source: "manual", result: "success", qaResultId: passed.body.id, recordedBy: { name: "opsAgent" } });

    const ready = await detail(qaAgent, id);
    expect(ready.body.development.changeSet.ready).toEqual({ qa: true, deploy: true });
    expect(ready.body.can).toContain("resolve");
    const resolved = await move(qaAgent, id, { action: "resolve", expectedVersion: ready.body.version, message: "2026.12.10 배포로 해결했습니다.", releasedVersion: "2026.12.10" });
    expect(resolved.status).toBe(200);
    expect(resolved.body.status).toBe("resolved");
    const kinds = ready.body.timeline.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["change_set_changed", "qa_recorded", "deploy_verified"]));
    // 고객 타임라인에는 내부 기록이 없다.
    expect(JSON.stringify((await detail(customer, id)).body.timeline)).not.toContain("qa_recorded");
  });

  it("고객이 다시 열면 새 QA와 운영 반영 확인이 필요하다", async () => {
    const before = await detail(customer, id);
    const reopened = await move(customer, id, { action: "reopen", expectedVersion: before.body.version, message: "아직 멈춥니다" });
    expect(reopened.status).toBe(200);
    const view = await detail(qaAgent, id);
    expect(view.body.development.changeSet).toEqual({ version: 2, items: 1, ready: { qa: false, deploy: false } });
    expect(view.body.releasedVersion).toBeNull();
    expect((await move(qaAgent, id, { action: "resolve", expectedVersion: view.body.version, message: "다시 고침" })).body.error.missing).toEqual(["qa", "deploy"]);
  });

  it("참조를 더하면 이전 QA가 최신이 아니게 되고, 병합 PR 제외는 관리자만 사유와 함께 한다", async () => {
    let cs = (await set(qaAgent, id)).body;
    const passed = await recordQa(qaAgent, id, { changeSetVersion: cs.version, result: "passed", note: "다시 확인" });
    const bad = await qaAgent.call(changeItems, "POST", "/x", { params: { ticketId: id }, body: { action: "add_reference", changeSetVersion: cs.version, kind: "commit", reference: "xyz", reason: "핫픽스" } });
    expect(bad.status).toBe(422);
    const added = await qaAgent.call(changeItems, "POST", "/x", {
      params: { ticketId: id },
      body: { action: "add_reference", changeSetVersion: cs.version, kind: "commit", reference: "ABCDEF1", reason: "PR 없이 반영한 핫픽스" },
    });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ version: cs.version + 1, items: 2, refs: [{ kind: "commit", reference: "abcdef1", addedBy: { name: "qaAgent" } }] });
    expect(added.body.qa).toMatchObject({ id: passed.body.id, current: false });
    const stale = await verify(opsAgent, id, { qaResultId: passed.body.id, verifiedAt: verifiedNow(), versionRef: "v", result: "success", evidence: "e", reason: "r" });
    expect(stale.body.error.fields[0].field).toBe("qaResultId");

    cs = added.body;
    const exclude = { action: "exclude_pull_request", changeSetVersion: cs.version, prNumber: 101, reason: "다른 티켓의 PR" };
    expect((await qaAgent.call(changeItems, "POST", "/x", { params: { ticketId: id }, body: exclude })).status).toBe(403);
    const excluded = await admin.call(changeItems, "POST", "/x", { params: { ticketId: id }, body: exclude });
    expect(excluded.body).toMatchObject({ version: cs.version + 1, items: 1, pullRequests: [{ number: 101, excluded: { by: { name: "admin" }, reason: "다른 티켓의 PR" } }] });
    expect((await admin.call(changeItems, "POST", "/x", { params: { ticketId: id }, body: { ...exclude, changeSetVersion: cs.version + 1 } })).status).toBe(422);
  });

  it("토큰으로는 QA·운영 반영을 기록할 수 없다", async () => {
    const value = `unk_${randomToken(32)}`;
    await t.db.insert(apiTokens).values({
      organizationId: orgId,
      userId: u.qaAgent.id,
      name: "ci",
      tokenPrefix: value.slice(0, 12),
      tokenHash: sha256(value),
      scopes: ["tickets:write"],
      expiresAt: new Date(Date.now() + 86_400_000),
      createdBy: u.qaAgent.id,
    });
    const reply = await client({ token: value, ip: "198.51.100.49" }).call(qa, "POST", "/x", { params: { ticketId: id }, body: { changeSetVersion: 1, result: "passed", note: "x" } });
    expect(reply.status).toBe(403);
  });
});

describe("주기 단계", () => {
  it("코드 변경 티켓이 있으면 티켓마다의 QA 통과·운영 반영으로 단계가 넘어간다", async () => {
    // 새 프로젝트·주기에서 본다.
    const created = await qaAgent.call(createProject, "POST", "/x", { body: { name: "결제" } });
    const pid = created.body.id;
    await t.db.update(projects).set({ repositoryId: (await t.db.select().from(githubRepositories).where(eq(githubRepositories.repoId, 10)))[0].id }).where(eq(projects.publicId, pid));
    const project = await qaAgent.call(getProject, "GET", "/x", { params: { projectId: pid } });
    const cid = project.body.cycle.id;
    [projectId, cycleId] = [pid, cid];
    const task = await qaAgent.call(createTask, "POST", "/x", { params: { projectId: pid }, body: { title: "결제 수정", cycleId: cid }, headers: { "idempotency-key": key() } });
    expect(task.status).toBe(201);
    expect((await qaAgent.call(confirmScope, "POST", "/x", { params: { cycleId: cid }, body: { reason: "이번 주기 범위" } })).status).toBe(200);
    expect((await qaAgent.call(patchTask, "PATCH", "/x", { params: { taskId: task.body.id }, body: { expectedVersion: task.body.version, status: "done" } })).status).toBe(200);

    const { id, issueNumber } = await codeTicket("결제 실패");
    await mergePull(issueNumber, 202, SHA("b"));
    const stage = async () => (await qaAgent.call(getProject, "GET", "/x", { params: { projectId: pid } })).body.cycle;
    expect(await stage()).toMatchObject({ stage: "qa", confirmable: null, checks: { codeTickets: 1, codeQaPassed: 0, codeDeployed: 0 } });
    const passed = await recordQa(qaAgent, id, { changeSetVersion: 1, result: "passed", note: "확인" });
    expect(await stage()).toMatchObject({ stage: "release", confirmable: null, checks: { codeQaPassed: 1, codeDeployed: 0 } });
    await verify(opsAgent, id, { qaResultId: passed.body.id, verifiedAt: verifiedNow(), versionRef: "v2", result: "success", evidence: "https://deploy/2", reason: "수동" });
    expect(await stage()).toMatchObject({ stage: "notice", checks: { codeDeployed: 1 } });
  });
});
