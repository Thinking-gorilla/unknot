import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as confirmStage } from "@/app/api/v1/cycles/[cycleId]/confirmations/route";
import { POST as confirmScope } from "@/app/api/v1/cycles/[cycleId]/scope/route";
import { PUT as putRelease } from "@/app/api/v1/projects/[projectId]/cycles/[cycleId]/release/route";
import { PUT as putMembers } from "@/app/api/v1/projects/[projectId]/members/route";
import { PUT as putImport } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/issue-import/route";
import { POST as removeRepo } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/remove/route";
import { GET as getRepo, PATCH as patchRepo } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/route";
import { GET as repoTransfers } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/transfers/route";
import { GET as listRepos, POST as connectRepo } from "@/app/api/v1/projects/[projectId]/repositories/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/projects/[projectId]/tasks/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as postTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/route";
import { GET as previewTaskIssue } from "@/app/api/v1/tasks/[taskId]/github-issue/preview/route";
import { POST as changeItems } from "@/app/api/v1/tickets/[ticketId]/change-set/items/route";
import { GET as changeSet } from "@/app/api/v1/tickets/[ticketId]/change-set/route";
import { POST as deploy } from "@/app/api/v1/tickets/[ticketId]/deploy-verifications/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as qa } from "@/app/api/v1/tickets/[ticketId]/qa-results/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import { apiTokens, auditLogs, customers, deploymentRecords, githubInstallations, githubRepositories, notifications, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTransfer, processWebhook } from "@/server/services/github";
import { processTaskIssue } from "@/server/services/task-issues";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";
import { fakeGitHub, linkRepo, WEBHOOK_SECRET } from "../helpers/github";

/** AC-28 프로젝트 다중 저장소(TEST-ACCEPTANCE §20). */
const t = createTestApp();
const gh = fakeGitHub();
t.app.github = gh.client;
const PASSWORD = "correct horse battery 9";
const INSTALLATION = 120;
const WEB = { repoId: 20, fullName: "acme/web" };
const API = { repoId: 21, fullName: "acme/api" };
const APP = { repoId: 22, fullName: "acme/app" };
const SHA = (c: string) => c.repeat(40);
let n = 0;
const key = () => `m12-key-${++n}-${Date.now()}`;
let delivery = 0;
let ids = 5000;
let clock = Date.now() + 60_000;
const later = () => new Date((clock += 1000)).toISOString();

const admin = client({ ip: "198.51.100.120" });
const gap = client({ ip: "198.51.100.121" }); // 프로젝트 담당자
const eul = client({ ip: "198.51.100.122" }); // BE 담당자
const byung = client({ ip: "198.51.100.123" }); // iOS 담당자
const jung = client({ ip: "198.51.100.124" }); // BE 담당자
const customer = client({ ip: "198.51.100.125" });
const u: Record<string, typeof users.$inferSelect> = {};
const repo: Record<"web" | "api" | "app", string> = { web: "", api: "", app: "" };
let P = "";
let Q = "";
let token = "";

type C = ReturnType<typeof client>;
const params = (repositoryId: string, projectId = P) => ({ params: { projectId, repositoryId } });
const view = (c: C, repositoryId: string, projectId = P) => c.call(getRepo, "GET", "/x", params(repositoryId, projectId));
const notes = async (who: string, kind: string) =>
  (await t.db.select().from(notifications).where(and(eq(notifications.userId, u[who].id), eq(notifications.kind, kind as never)))).length;

async function hook(event: string, body: Record<string, unknown>, repoId: number, id = `m12-d-${++delivery}`) {
  const raw = JSON.stringify({ installation: { id: INSTALLATION }, repository: { id: repoId }, ...body });
  const response = await webhook(
    new Request(`${APP_URL}/api/v1/webhooks/github`, {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`, "x-github-delivery": id, "x-github-event": event },
      body: raw,
    }),
  );
  return { status: response.status, id, result: response.status === 202 ? await processWebhook(t.app, id) : null };
}

const deployment = (repoId: number, o: { sha: string; environment: string; state: string; rollback?: boolean; version: string }, id?: string) =>
  hook(
    "deployment_status",
    {
      action: "created",
      deployment: { id: ++ids, sha: o.sha, ref: o.version, environment: o.environment, task: o.rollback ? "rollback" : "deploy", payload: { version: o.version } },
      deployment_status: { id: ++ids, state: o.state, environment: o.environment, target_url: "https://ci.test/run", created_at: later() },
    },
    repoId,
    id,
  );

async function startedTicket(title: string) {
  const created = await customer.call(createTicket, "POST", "/api/v1/tickets", {
    body: { type: "bug", title, body: "화면이 멈춥니다.", reproSteps: "1. 접속", expectedResult: "정상 표시" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const patched = await gap.call(patchTicket, "PATCH", "/x", { params: { ticketId: created.body.id }, body: { expectedVersion: created.body.version, assigneeId: u.gap.publicId, projectId: P } });
  const started = await gap.call(transition, "POST", "/x", { params: { ticketId: created.body.id }, body: { action: "start", expectedVersion: patched.body.version } });
  expect(started.status).toBe(200);
  return created.body.id as string;
}

const ticket = (id: string) => gap.call(getTicket, "GET", "/x", { params: { ticketId: id } });

/** 미리보기 → 이관 요청. repositoryId 를 빼면 기본 저장소로 간다. */
async function transfer(ticketId: string, repositoryId?: string) {
  const current = await ticket(ticketId);
  const p = await gap.call(preview, "POST", "/x", {
    params: { ticketId },
    body: { expectedVersion: current.body.version, title: "이관", summary: "원인 확인 필요", ...(repositoryId ? { repositoryId } : {}) },
  });
  if (p.status !== 200) return { preview: p, id: "" };
  const r = await gap.call(requestTransfer, "POST", "/x", { params: { ticketId }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
  expect(r.status).toBe(202);
  return { preview: p, id: r.body.id as string };
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "M12 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  for (const k of ["gap", "eul", "byung", "jung"]) {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m12.test`, name: k, password: PASSWORD, role: "agent", allCustomers: true });
  }
  u.admin = await createHumanUser(t.db, { organizationId: org.id, email: "admin@m12.test", name: "admin", password: PASSWORD, role: "admin" });
  u.customer = await createHumanUser(t.db, { organizationId: org.id, email: "customer@m12.test", name: "customer", password: PASSWORD, role: "customer", customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [gap, "gap"], [eul, "eul"], [byung, "byung"], [jung, "jung"], [customer, "customer"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email: `${k}@m12.test`, password: PASSWORD } })).status).toBe(200);
  }
  gh.installations.set(INSTALLATION, { accountLogin: "acme", users: ["octo"], repos: [WEB, API, APP].map((r) => ({ ...r, isPrivate: true })) });
  const [installation] = await t.db.insert(githubInstallations).values({ organizationId: org.id, installationId: INSTALLATION, accountLogin: "acme", accountType: "Organization", connectedBy: u.gap.id }).returning();
  const rows = await t.db
    .insert(githubRepositories)
    .values([WEB, API, APP].map((r) => ({ organizationId: org.id, installationRef: installation.id, repoId: r.repoId, fullName: r.fullName, isPrivate: true, allowed: true })))
    .returning();
  [repo.web, repo.api, repo.app] = rows.map((r) => r.publicId);

  P = (await gap.call(createProject, "POST", "/x", { body: { name: "P 서비스" } })).body.id;
  Q = (await gap.call(createProject, "POST", "/x", { body: { name: "Q 서비스" } })).body.id;
  const members = (list: string[]) => ({ members: [{ userId: u.gap.publicId, role: "owner" }, ...list.map((k) => ({ userId: u[k].publicId, role: "member" }))] });
  expect((await gap.call(putMembers, "PUT", "/x", { params: { projectId: P }, body: members(["eul", "byung", "jung"]) })).status).toBe(200);
  expect((await gap.call(putMembers, "PUT", "/x", { params: { projectId: Q }, body: members(["jung"]) })).status).toBe(200);
  // v0.25 시절의 단일 연결(마이그레이션으로 옮겨진 상태와 같다).
  await linkRepo(t.db, P, rows[0].id, "web");

  token = `unk_${randomBytes(24).toString("hex")}`;
  await t.db.insert(apiTokens).values({
    organizationId: org.id,
    userId: u.gap.id,
    name: "m12",
    tokenPrefix: token.slice(0, 12),
    tokenHash: createHash("sha256").update(token).digest("hex"),
    scopes: ["projects:read"],
    expiresAt: new Date(Date.now() + 86_400_000),
    createdBy: u.gap.id,
  });
});
afterAll(t.close);

describe("AC-28 저장소 연결과 담당자", () => {
  it("저장소 여러 개를 연결하고 담당자 여러 명에게 알린다. 중복 연결과 대소문자만 다른 이름표는 거절한다", async () => {
    const connect = (c: C, projectId: string, body: object) => c.call(connectRepo, "POST", "/x", { params: { projectId }, body });
    const be = await connect(gap, P, { repositoryId: repo.api, label: "BE", ownerIds: [u.eul.publicId, u.jung.publicId] });
    expect(be.status).toBe(201);
    expect(be.body).toMatchObject({ label: "BE", isDefault: false, owners: expect.arrayContaining([expect.objectContaining({ name: "eul" }), expect.objectContaining({ name: "jung" })]) });
    expect((await connect(gap, P, { repositoryId: repo.app, label: "iOS", ownerIds: [u.byung.publicId] })).status).toBe(201);

    const again = await connect(gap, P, { repositoryId: repo.api, label: "BE2" });
    expect(again.body.error.fields).toEqual([expect.objectContaining({ field: "repositoryId", code: "DUPLICATE" })]);
    const lower = await connect(gap, P, { repositoryId: repo.app, label: "be" });
    expect(lower.body.error.fields?.[0]).toMatchObject({ field: expect.stringMatching(/label|repositoryId/), code: "DUPLICATE" });
    // 담당자는 그 프로젝트 구성원이어야 한다.
    expect((await connect(gap, Q, { repositoryId: repo.api, label: "BE", ownerIds: [u.byung.publicId] })).status).toBe(422);
    expect((await connect(gap, Q, { repositoryId: repo.api, label: "BE", ownerIds: [u.jung.publicId] })).status).toBe(201);
    // 구성원(담당자 아님)은 연결하지 못한다.
    expect((await connect(eul, P, { repositoryId: repo.web, label: "x" })).status).toBe(403);

    for (const k of ["eul", "jung", "byung"]) expect(await notes(k, "repository_assigned")).toBeGreaterThanOrEqual(1);
    expect(await notes("gap", "repository_assigned")).toBe(0);

    const list = await gap.call(listRepos, "GET", "/x", { params: { projectId: P } });
    expect(list.body.items.map((i: { label: string; isDefault: boolean }) => `${i.label}:${i.isDefault}`)).toEqual(["web:true", "BE:false", "iOS:false"]);
    expect((await gap.call(getProject, "GET", "/x", { params: { projectId: P } })).body.repository).toMatchObject({ fullName: WEB.fullName });
  });

  it("저장소 담당자는 자기 저장소의 가져오기 범위만 바꾼다. 같은 저장소의 다른 프로젝트와 같은 범위는 거절한다", async () => {
    const put = (c: C, repositoryId: string, body: object, projectId = P) => c.call(putImport, "PUT", "/x", { ...params(repositoryId, projectId), body });
    expect((await put(eul, repo.api, { mode: "label", value: "backend" })).status).toBe(202);
    expect((await view(gap, repo.api)).body.issueImport).toEqual({ mode: "label", value: "backend" });
    const ios = await put(eul, repo.app, { mode: "label", value: "ios" });
    expect([ios.status, ios.body.error.code]).toEqual([403, "ACTION_NOT_ALLOWED"]);
    const be = (await view(eul, repo.api)).body;
    expect(be.can).toEqual(["import"]);
    const rename = await eul.call(patchRepo, "PATCH", "/x", { ...params(repo.api), body: { expectedVersion: be.version, label: "Backend" } });
    expect(rename.body.error.code).toBe("ACTION_NOT_ALLOWED");
    const dup = await put(gap, repo.api, { mode: "label", value: "backend" }, Q);
    expect(dup.body.error.fields).toEqual([expect.objectContaining({ field: "value", code: "DUPLICATE" })]);
    expect((await put(gap, repo.api, { mode: "label", value: "q-only" }, Q)).status).toBe(202);
  });
});

describe("AC-28 여러 저장소 이관과 저장소별 운영 반영", () => {
  let A = "";
  let B = "";

  it("한 티켓을 BE와 iOS로 이관하고, 저장소를 고르지 않으면 기본 저장소로 간다. 같은 저장소 재이관은 거절한다", async () => {
    A = await startedTicket("결제 버튼 오류");
    const toBe = await transfer(A, repo.api);
    expect(toBe.preview.body.repository).toMatchObject({ fullName: API.fullName });
    expect(await processTransfer(t.app, toBe.id)).toBe("linked");
    const toApp = await transfer(A, repo.app);
    expect(await processTransfer(t.app, toApp.id)).toBe("linked");
    expect(gh.issues(API.fullName)).toHaveLength(1);
    expect(gh.issues(APP.fullName)).toHaveLength(1);

    const detail = (await ticket(A)).body.development;
    expect(detail.transfers.map((x: { label: string; status: string }) => `${x.label}:${x.status}`).sort()).toEqual(["BE:linked", "iOS:linked"]);
    expect(detail.transferTargets.map((x: { label: string }) => x.label)).toEqual(["web"]);

    B = await startedTicket("배송 조회 오류");
    const toDefault = await transfer(B);
    expect(toDefault.preview.body.repository).toMatchObject({ fullName: WEB.fullName });
    expect(await processTransfer(t.app, toDefault.id)).toBe("linked");

    const dup = await transfer(A, repo.api);
    expect(dup.preview.body.error.fields).toEqual([expect.objectContaining({ field: "repositoryId", code: "DUPLICATE" })]);
  });

  it("같은 번호의 PR 둘을 저장소별로 구분하고, 저장소마다 운영 반영을 확인해야 해결된다", async () => {
    const merged = { api: SHA("a"), app: SHA("b") };
    for (const [r, which] of [[API, "api"], [APP, "app"]] as const) {
      const issue = gh.issues(r.fullName).at(-1)!.number;
      gh.setPull(r.fullName, { number: 7, title: `fix #${issue}`, url: `https://github.test/${r.fullName}/pull/7`, state: "merged", draft: false, mergedAt: new Date().toISOString(), mergeCommitSha: merged[which], closes: [issue] });
      expect((await hook("pull_request", { action: "closed", pull_request: { number: 7 } }, r.repoId)).result).toBe("processed");
    }
    let set = await gap.call(changeSet, "GET", "/x", { params: { ticketId: A } });
    expect(set.body.pullRequests.map((p: { number: number; repository: { label: string } }) => `${p.repository.label}#${p.number}`).sort()).toEqual(["BE#7", "iOS#7"]);
    expect(set.body.repositories.map((r: { label: string }) => r.label).sort()).toEqual(["BE", "iOS"]);

    // PR 제외는 관리자만 한다(코드·상태 정의서 15.3).
    const exclude = await admin.call(changeItems, "POST", "/x", { params: { ticketId: A }, body: { action: "exclude_pull_request", changeSetVersion: set.body.version, prNumber: 7, reason: "상관없음" } });
    expect(exclude.body.error.fields).toEqual([expect.objectContaining({ field: "repositoryId", code: "REQUIRED" })]);

    const passed = await gap.call(qa, "POST", "/x", { params: { ticketId: A }, body: { changeSetVersion: set.body.version, result: "passed", note: "둘 다 확인" } });
    expect(passed.status).toBe(201);
    gh.contains(API.fullName, SHA("c"), [merged.api]);
    await deployment(API.repoId, { sha: SHA("c"), environment: "production", state: "success", version: "api-1.0" });
    const [record] = await t.db.select().from(deploymentRecords).where(eq(deploymentRecords.releaseVersion, "api-1.0"));
    const byRecord = await gap.call(deploy, "POST", "/x", { params: { ticketId: A }, body: { qaResultId: passed.body.id, deploymentId: record.publicId, reason: "BE 운영 배포" } });
    expect(byRecord.status).toBe(201);
    expect(byRecord.body.repository).toMatchObject({ label: "BE" });

    const resolve = async () => gap.call(transition, "POST", "/x", { params: { ticketId: A }, body: { action: "resolve", expectedVersion: (await ticket(A)).body.version, message: "고쳤습니다" } });
    const blocked = await resolve();
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({ code: "VERIFICATION_REQUIRED", missing: ["deploy"], repositories: ["iOS"] });

    // 수동 확인은 QA 기록자가 아닌 사람이, 저장소를 골라 한다.
    const noRepo = await byung.call(deploy, "POST", "/x", { params: { ticketId: A }, body: { qaResultId: passed.body.id, verifiedAt: new Date().toISOString(), versionRef: "ios-1.0", result: "success", evidence: "TestFlight 1.0(12)", reason: "스토어 출시 확인" } });
    expect(noRepo.body.error.fields).toEqual([expect.objectContaining({ field: "repositoryId", code: "REQUIRED" })]);
    const manual = await byung.call(deploy, "POST", "/x", {
      params: { ticketId: A },
      body: { qaResultId: passed.body.id, repositoryId: repo.app, verifiedAt: new Date().toISOString(), versionRef: "ios-1.0", result: "success", evidence: "TestFlight 1.0(12)", reason: "스토어 출시 확인" },
    });
    expect(manual.status).toBe(201);
    expect((await resolve()).status).toBe(200);

    await deployment(API.repoId, { sha: SHA("d"), environment: "production", state: "success", rollback: true, version: "api-0.9" });
    set = await gap.call(changeSet, "GET", "/x", { params: { ticketId: A } });
    const state = Object.fromEntries(set.body.repositories.map((r: { label: string; verification: { rolledBack: boolean } }) => [r.label, r.verification.rolledBack]));
    expect(state).toEqual({ BE: true, iOS: false });
  });

  it("담당 저장소의 운영 배포·실패·롤백마다 담당자에게 한 번씩 알린다", async () => {
    const before = { jung: await notes("jung", "repository_deployment"), byung: await notes("byung", "repository_deployment") };
    const ok = await deployment(API.repoId, { sha: SHA("e"), environment: "production", state: "success", version: "api-1.1" });
    await deployment(API.repoId, { sha: SHA("f"), environment: "production", state: "failure", version: "api-1.2" });
    await deployment(API.repoId, { sha: SHA("e"), environment: "staging", state: "success", version: "api-1.1" });
    await deployment(API.repoId, { sha: SHA("1"), environment: "production", state: "success", rollback: true, version: "api-1.0" });
    expect((await hook("deployment_status", {}, API.repoId, ok.id)).status).toBe(204);
    // 정은 P와 Q 양쪽의 api 담당자지만 사건마다 한 번만 받는다.
    expect((await notes("jung", "repository_deployment")) - before.jung).toBe(3);
    expect((await notes("byung", "repository_deployment")) - before.byung).toBe(0);
  });
});

describe("AC-28 주기의 저장소별 운영 반영 근거", () => {
  it("대상 저장소마다 근거가 있어야 고객 안내로 넘어가고, 하나가 롤백되면 운영 배포로 돌아간다", async () => {
    const cycle = (await gap.call(getProject, "GET", "/x", { params: { projectId: P } })).body.cycle.id;
    expect((await gap.call(confirmScope, "POST", "/x", { params: { cycleId: cycle }, body: { reason: "범위 확정" } })).status).toBe(200);
    for (const [title, repositoryId] of [["웹 화면", repo.web], ["API 추가", repo.api]] as const) {
      const task = await gap.call(createTask, "POST", "/x", { params: { projectId: P }, body: { title, status: "done", progress: 100, cycleId: cycle }, headers: { "idempotency-key": key() } });
      expect(task.status).toBe(201);
      const p = await gap.call(previewTaskIssue, "GET", `/x?repositoryId=${repositoryId}`, { params: { taskId: task.body.id } });
      expect(p.status).toBe(200);
      const made = await gap.call(postTaskIssue, "POST", "/x", { params: { taskId: task.body.id }, body: { title: p.body.title, body: p.body.body, repositoryId } });
      expect(made.status).toBe(202);
      expect(await processTaskIssue(t.app, made.body.id)).toBe("linked");
      // 이슈가 닫혀야 작업이 완료된다.
      const fullName = repositoryId === repo.web ? WEB.fullName : API.fullName;
      const issue = gh.issues(fullName).at(-1)!;
      issue.state = "closed";
      expect((await hook("issues", { action: "closed", issue: { number: issue.number } }, fullName === WEB.fullName ? WEB.repoId : API.repoId)).result).toBe("processed");
    }
    expect((await gap.call(confirmStage, "POST", "/x", { params: { cycleId: cycle }, body: { stage: "qa", reason: "QA 통과" } })).status).toBe(200);

    const prod = async (r: typeof WEB, version: string, sha: string) => {
      await deployment(r.repoId, { sha, environment: "production", state: "success", version });
      return (await t.db.select().from(deploymentRecords).where(and(eq(deploymentRecords.releaseVersion, version), eq(deploymentRecords.kind, "deployment"))))[0].publicId;
    };
    const designate = (deploymentId: string) => gap.call(putRelease, "PUT", "/x", { params: { projectId: P, cycleId: cycle }, body: { deploymentId } });
    let reply = await designate(await prod(API, "api-2.0", SHA("2")));
    expect(reply.status).toBe(200);
    expect(reply.body.cycle.stage).toBe("release");
    expect(reply.body.cycle.releaseTargets.map((r: { label: string }) => r.label).sort()).toEqual(["BE", "web"]);
    reply = await designate(await prod(WEB, "web-2.0", SHA("3")));
    expect(reply.body.cycle.stage).toBe("notice");
    expect(reply.body.cycle.releases).toHaveLength(2);

    await deployment(WEB.repoId, { sha: SHA("4"), environment: "production", state: "success", rollback: true, version: "web-1.9" });
    const cycleView = (await gap.call(getProject, "GET", "/x", { params: { projectId: P } })).body.cycle;
    expect(cycleView.stage).toBe("release");
    expect(Object.fromEntries(cycleView.releases.map((r: { repository: { label: string }; valid: boolean }) => [r.repository.label, r.valid]))).toEqual({ BE: true, web: false });
  });
});

describe("AC-28 구성원 정리, 저장소 화면, 토큰, 빼기", () => {
  it("구성원에서 빠진 사람만 저장소 담당에서 빠지고 감사 이력이 남는다", async () => {
    const body = { members: [{ userId: u.gap.publicId, role: "owner" }, { userId: u.byung.publicId, role: "member" }, { userId: u.jung.publicId, role: "member" }] };
    expect((await gap.call(putMembers, "PUT", "/x", { params: { projectId: P }, body })).status).toBe(200);
    expect((await view(gap, repo.api)).body.owners.map((o: { name: string }) => o.name)).toEqual(["jung"]);
    const logs = await t.db.select().from(auditLogs).where(eq(auditLogs.action, "project_repository.owner_cleared"));
    expect(logs).toHaveLength(1);
  });

  it("저장소 화면의 건수는 이관 목록과 같고, 토큰은 읽기만 된다", async () => {
    const be = (await view(gap, repo.api)).body;
    const linked = await gap.call(repoTransfers, "GET", "/x?status=linked", params(repo.api));
    expect(linked.body.items).toHaveLength(be.counts.linkedTransfers);
    expect(be.counts.linkedTransfers).toBe(1);
    expect(be.lastProduction).not.toBeNull();

    const reader = client({ token });
    const list = await reader.call(listRepos, "GET", "/x", { params: { projectId: P } });
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { label: string }) => i.label)).toEqual(["web", "BE", "iOS"]);
    const write = await reader.call(connectRepo, "POST", "/x", { params: { projectId: Q }, body: { repositoryId: repo.app, label: "iOS" } });
    expect([write.status, write.body.error.code]).toEqual([403, "TOKEN_NOT_ALLOWED"]);
  });

  it("진행 중 이관이 있으면 뺄 수 없고, 연결 뒤에는 빠지며 새 이관 대상에서 사라진다", async () => {
    const C = await startedTicket("알림 오류");
    const pending = await transfer(C, repo.api);
    const busy = await gap.call(removeRepo, "POST", "/x", { ...params(repo.api), body: { reason: "정리" } });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatchObject({ code: "REPOSITORY_BUSY", blocking: { transfers: 1, taskIssues: 0 } });
    expect(await processTransfer(t.app, pending.id)).toBe("linked");
    expect((await gap.call(removeRepo, "POST", "/x", { ...params(repo.api), body: { reason: "정리" } })).status).toBe(200);

    // 연결된 이관은 그대로 남고, 새 이관 대상에는 BE가 없다.
    const dev = (await ticket(C)).body.development;
    expect(dev.transfers.map((x: { status: string }) => x.status)).toEqual(["linked"]);
    expect(dev.transferTargets.map((x: { label: string }) => x.label).sort()).toEqual(["iOS", "web"]);
    const list = await gap.call(listRepos, "GET", "/x", { params: { projectId: P } });
    expect(list.body.items.map((i: { label: string }) => i.label)).toEqual(["web", "iOS"]);
  });
});
