import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as reauth } from "@/app/api/v1/auth/reauth/route";
import { GET as installationView } from "@/app/api/v1/admin/github/installation/route";
import { PUT as putRepos } from "@/app/api/v1/admin/github/installation/repositories/route";
import { POST as startInstall } from "@/app/api/v1/admin/github/installations/start/route";
import { POST as confirmNotCreated } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/confirm-not-created/route";
import { POST as manualLink } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/manual-link/route";
import { POST as reconcile } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/reconcile/route";
import { POST as retry } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/retry/route";
import { POST as unlink } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/unlink/route";
import { GET as setup } from "@/app/api/v1/integrations/github/setup/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { GET as getProject } from "@/app/api/v1/projects/[projectId]/route";
import { POST as putProjectRepo } from "@/app/api/v1/projects/[projectId]/repositories/route";
import { GET as repoOptions } from "@/app/api/v1/projects/repository-options/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { GET as getTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/[transferId]/route";
import { GET as getTicket, PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { POST as transition } from "@/app/api/v1/tickets/[ticketId]/transitions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import { customers, notifications, webhookDeliveries, type users } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTransfer, processWebhook } from "@/server/services/github";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";
import { fakeGitHub, WEBHOOK_SECRET } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
const PASSWORD = "correct horse battery 9";
const INSTALLATION = 4242;
const REPO = "acme/app";
let n = 0;
const key = () => `m3-key-${++n}-${Date.now()}`;

const admin = client({ ip: "198.51.100.31" });
const agent = client({ ip: "198.51.100.32" });
const outsider = client({ ip: "198.51.100.33" });
const customer = client({ ip: "198.51.100.34" });
const u: Record<string, typeof users.$inferSelect> = {};
let projectId = "";
let cycleId = "";
let repoId = "";

type C = ReturnType<typeof client>;
const detail = (c: C, id: string) => c.call(getTicket, "GET", "/x", { params: { ticketId: id } });
const move = (c: C, id: string, body: object) => c.call(transition, "POST", "/x", { params: { ticketId: id }, body });

async function signIn(c: C, email: string) {
  expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email, password: PASSWORD } })).status).toBe(200);
}

/** 고객이 접수하고 담당자가 프로젝트에 넣은 티켓. */
async function projectTicket(title = "결제 버튼이 안 눌립니다") {
  const created = await customer.call(createTicket, "POST", "/api/v1/tickets", {
    body: { type: "bug", title, body: "결제 화면에서 버튼이 반응하지 않습니다.", reproSteps: "1. 장바구니 2. 결제", expectedResult: "결제 창이 열린다" },
    headers: { "idempotency-key": key() },
  });
  expect(created.status).toBe(201);
  const patched = await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: created.body.id }, body: { expectedVersion: created.body.version, projectId, cycleId, assigneeId: u.agent.publicId } });
  expect(patched.status).toBe(200);
  return patched.body as { id: string; version: number };
}

/** 미리보기 → 이관 요청. */
async function transfer(ticket: { id: string; version: number }, by: C = agent) {
  const p = await by.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title: "결제 버튼 무반응", summary: "결제 버튼 클릭 이벤트가 연결되지 않음" } });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const reply = await by.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
  return { preview: p, reply };
}

function signedWebhook(event: string, payload: object, deliveryId: string, secret = WEBHOOK_SECRET) {
  const raw = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  return webhook(
    new Request(`${APP_URL}/api/v1/webhooks/github`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature, "x-github-delivery": deliveryId, "x-github-event": event },
      body: raw,
    }),
  );
}

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  const [a] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const make = async (k: string, role: "admin" | "agent" | "customer", extra: { customerId?: number; allCustomers?: boolean } = {}) => {
    u[k] = await createHumanUser(t.db, { organizationId: org.id, email: `${k}@m3.test`, name: k, password: PASSWORD, role, ...extra });
  };
  await make("admin", "admin");
  await make("agent", "agent", { allCustomers: true });
  await make("outsider", "agent", { allCustomers: true });
  await make("customer", "customer", { customerId: a.id });
  for (const [c, k] of [[admin, "admin"], [agent, "agent"], [outsider, "outsider"], [customer, "customer"]] as const) await signIn(c, `${k}@m3.test`);
  gh.installations.set(INSTALLATION, {
    accountLogin: "acme",
    users: ["octo"],
    repos: [
      { repoId: 1, fullName: REPO, isPrivate: true },
      { repoId: 2, fullName: "acme/site", isPrivate: false },
    ],
  });
  const created = await agent.call(createProject, "POST", "/x", { body: { name: "결제 개선" } });
  expect(created.status).toBe(201);
  projectId = created.body.id;
  cycleId = (await agent.call(getProject, "GET", "/x", { params: { projectId } })).body.cycle.id;
});
afterAll(t.close);

describe("설치 연결과 사용 저장소", () => {
  it("서버에 GitHub 설정이 없으면 설치를 시작할 수 없다", async () => {
    t.app.github = null;
    const reply = await admin.call(startInstall, "POST", "/x");
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("GITHUB_NOT_CONFIGURED");
    t.app.github = gh.client;
  });

  it("state와 사용자 인증을 확인해야 연결되고, 새 저장소는 허용되지 않은 상태로 들어온다", async () => {
    expect((await agent.call(startInstall, "POST", "/x")).status).toBe(403);
    const started = await admin.call(startInstall, "POST", "/x");
    expect(started.status).toBe(200);
    const state = new URL(started.body.url).searchParams.get("state")!;
    const back = (q: string, c: C = admin) => c.call(setup, "GET", `/api/v1/integrations/github/setup?${q}`);

    // state 가 틀리거나, 다른 관리자 세션이거나, 설치에 접근할 수 없는 사용자면 기존 설정을 그대로 둔다.
    const wrong = await back(`installation_id=${INSTALLATION}&state=nope&code=user:octo`);
    expect(wrong.status).toBe(302);
    expect(wrong.headers.get("location")).toContain("reason=state");
    const stranger = await back(`installation_id=${INSTALLATION}&state=${state}&code=user:mallory`);
    expect(stranger.headers.get("location")).toContain("reason=installation");
    expect((await admin.call(installationView, "GET", "/x")).body.installation).toBeNull();
    // state 는 한 번만 쓴다.
    expect((await back(`installation_id=${INSTALLATION}&state=${state}&code=user:octo`)).headers.get("location")).toContain("reason=state");

    const again = new URL((await admin.call(startInstall, "POST", "/x")).body.url).searchParams.get("state")!;
    const ok = await back(`installation_id=${INSTALLATION}&state=${again}&code=user:octo`);
    expect(ok.headers.get("location")).toBe(`${APP_URL}/admin/settings?tab=services&github=connected`);
    const view = await admin.call(installationView, "GET", "/x");
    expect(view.body.installation).toMatchObject({ accountLogin: "acme", status: "active" });
    expect(view.body.repositories.map((r: { fullName: string; allowed: boolean }) => [r.fullName, r.allowed])).toEqual([
      ["acme/app", false],
      ["acme/site", false],
    ]);
    // 허용하지 않은 저장소는 프로젝트에서 고를 수 없다.
    expect((await agent.call(repoOptions, "GET", "/x")).body.items).toEqual([]);
  });

  it("사용 저장소는 다시 인증한 뒤 전체 목록으로 바꾸고, 버전이 다르면 409", async () => {
    const view = (await admin.call(installationView, "GET", "/x")).body;
    repoId = view.repositories.find((r: { fullName: string }) => r.fullName === REPO).id;
    const body = { settingsVersion: view.settingsVersion, repositoryIds: [repoId] };
    t.advance(11 * 60_000); // 로그인 뒤 10분이 지나 다시 인증이 필요하다
    expect((await admin.call(putRepos, "PUT", "/x", { body })).status).toBe(403);
    expect((await admin.call(reauth, "POST", "/x", { body: { currentPassword: PASSWORD } })).status).toBe(204);
    const bad = await admin.call(putRepos, "PUT", "/x", { body: { settingsVersion: view.settingsVersion, repositoryIds: [repoId, "00000000-0000-4000-8000-000000000000"] } });
    expect(bad.status).toBe(422);
    const saved = await admin.call(putRepos, "PUT", "/x", { body });
    expect(saved.status).toBe(200);
    expect(saved.body.repositories.filter((r: { allowed: boolean }) => r.allowed).map((r: { fullName: string }) => r.fullName)).toEqual([REPO]);
    expect((await admin.call(putRepos, "PUT", "/x", { body })).status).toBe(409);
    expect((await agent.call(repoOptions, "GET", "/x")).body.items).toEqual([{ id: repoId, fullName: REPO, isPrivate: true }]);
  });

  it("프로젝트 담당자가 저장소를 고르고, 구성원이 아닌 담당자는 바꿀 수 없다", async () => {
    expect((await outsider.call(putProjectRepo, "POST", "/x", { params: { projectId }, body: { repositoryId: repoId } })).status).toBe(404);
    const saved = await agent.call(putProjectRepo, "POST", "/x", { params: { projectId }, body: { repositoryId: repoId } });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ repository: { id: repoId, fullName: REPO, isPrivate: true }, isDefault: true, usable: true, owners: [] });
  });
});

describe("이관", () => {
  it("미리보기는 허용된 필드만 담고, 같은 요청은 한 번만 만든다. 이관이 끝날 때까지 해결할 수 없다", async () => {
    const ticket = await projectTicket();
    const before = await detail(agent, ticket.id);
    expect(before.body.can).toContain("transfer");
    expect(before.body.development).toEqual({
      transfer: null,
      transfers: [],
      transferTargets: [{ id: repoId, label: expect.any(String), fullName: REPO, isDefault: true }],
      history: [],
      resolutionPath: "normal",
      changeSet: null,
    });
    expect((await outsider.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title: "x", summary: "y" } })).status).toBe(403);

    const { preview: p, reply } = await transfer(ticket);
    expect(p.body.repository.fullName).toBe(REPO);
    expect(p.body.body).toContain("### 재현 절차");
    expect(p.body.body).toContain(`${APP_URL}/ops/tickets/${ticket.id}`); // 비공개 저장소: 링크
    expect(p.body.body).not.toContain("customer@m3.test");
    expect(p.body.body).not.toContain("고객 A");
    expect(reply.status).toBe(202);
    expect(reply.body).toMatchObject({ status: "queued", issue: null, repository: { fullName: REPO } });

    // 같은 미리보기로 다른 키를 보내도 기존 이관을 돌려준다.
    const twice = await agent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
    expect(twice.status).toBe(200);
    expect(twice.body.id).toBe(reply.body.id);

    const pending = await detail(agent, ticket.id);
    expect(pending.body.development.resolutionPath).toBe("pending");
    expect(pending.body.can).not.toContain("resolve");
    expect(pending.body.can).not.toContain("transfer");
    expect((await move(agent, ticket.id, { action: "start", expectedVersion: pending.body.version })).status).toBe(200);
    const blocked = await move(agent, ticket.id, { action: "resolve", expectedVersion: pending.body.version + 1, message: "고쳤습니다" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("TRANSFER_PENDING");

    expect(await processTransfer(t.app, reply.body.id)).toBe("linked");
    expect(await processTransfer(t.app, reply.body.id)).toBe("skipped"); // 다시 돌아도 두 번 만들지 않는다
    expect(gh.issues(REPO)).toHaveLength(1);
    expect(gh.issues(REPO)[0].body).toContain("<!-- unknot:transfer:");

    const linked = await detail(agent, ticket.id);
    expect(linked.body.development.resolutionPath).toBe("code_change");
    expect(linked.body.development.transfer).toMatchObject({ status: "linked", linkKind: "created", issue: { number: 1, state: "open" } });
    // 코드 변경 경로: QA·운영 반영 확인(M4) 전에는 해결할 수 없다.
    expect(linked.body.can).not.toContain("resolve");
    expect(linked.body.development.changeSet).toEqual({ version: 0, items: 0, ready: { qa: false, deploy: false } });
    const one = await agent.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id } });
    expect(one.body.issue.url).toBe(`https://github.test/${REPO}/issues/1`);
    // 고객에게는 GitHub 정보가 보이지 않는다.
    const mine = await detail(customer, ticket.id);
    expect(mine.body).not.toHaveProperty("development");
    expect(JSON.stringify(mine.body.timeline)).not.toContain("transfer");
  });

  it("미리보기 뒤 티켓이 바뀌면 다시 확인하게 한다", async () => {
    const ticket = await projectTicket("미리보기 뒤 변경");
    const p = await agent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title: "t", summary: "s" } });
    await agent.call(patchTicket, "PATCH", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, urgency: "high" } });
    const stale = await agent.call(requestTransfer, "POST", "/x", { params: { ticketId: ticket.id }, body: { previewId: p.body.previewId }, headers: { "idempotency-key": key() } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("PREVIEW_STALE");
  });

  it("응답을 잃으면 확인 필요로 두고 알린다. 대조는 새 이슈 없이 유일한 이슈를 연결한다", async () => {
    const ticket = await projectTicket("응답 유실");
    const { reply } = await transfer(ticket);
    gh.state.createMode = "lost";
    expect(await processTransfer(t.app, reply.body.id)).toBe("needs_review");
    gh.state.createMode = "ok";
    const review = await agent.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id } });
    expect(review.body).toMatchObject({ status: "needs_review", errorKind: "unknown", can: ["reconcile"] });
    const [notice] = await t.db.select().from(notifications).where(and(eq(notifications.userId, u.agent.id), eq(notifications.kind, "transfer_failed")));
    expect(notice).toBeTruthy();

    const created = gh.state.created;
    const done = await agent.call(reconcile, "POST", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id } });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "linked", linkKind: "reconciled", reconcileCandidates: 1 });
    expect(gh.state.created).toBe(created);
  });

  it("대조가 0건이면 기다린 뒤 관리자가 미생성을 확정하고, 다시 시도는 한 번만 만든다", async () => {
    const ticket = await projectTicket("만들어지지 않음");
    const { reply } = await transfer(ticket);
    const id = reply.body.id;
    gh.state.createMode = "timeout";
    expect(await processTransfer(t.app, id)).toBe("needs_review");
    gh.state.createMode = "ok";
    expect((await agent.call(reconcile, "POST", "/x", { params: { ticketId: ticket.id, transferId: id } })).body).toMatchObject({ status: "needs_review", reconcileCandidates: 0 });
    expect((await agent.call(confirmNotCreated, "POST", "/x", { params: { ticketId: ticket.id, transferId: id }, body: { reason: "GitHub에서 확인함" } })).status).toBe(403);
    const early = await admin.call(confirmNotCreated, "POST", "/x", { params: { ticketId: ticket.id, transferId: id }, body: { reason: "GitHub에서 확인함" } });
    expect(early.status).toBe(422);
    expect(early.body.error.fields[0].field).toBe("lastAttemptAt");
    t.advance(11 * 60_000);
    const view = await admin.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: id } });
    expect(view.body.can).toEqual(["reconcile", "manual_link", "confirm_not_created"]);
    const confirmed = await admin.call(confirmNotCreated, "POST", "/x", { params: { ticketId: ticket.id, transferId: id }, body: { reason: "GitHub에서 확인함" } });
    expect(confirmed.body).toMatchObject({ status: "not_created", decisionReason: "GitHub에서 확인함" });
    // 미생성 확정이면 해결 경로는 일반이다.
    expect((await detail(agent, ticket.id)).body.development.resolutionPath).toBe("normal");

    const again = await agent.call(retry, "POST", "/x", { params: { ticketId: ticket.id, transferId: id } });
    expect(again.status).toBe(202);
    expect(again.body.status).toBe("queued");
    expect(await processTransfer(t.app, id)).toBe("linked");
    // 이미 연결됐으면 기존 연결을 200으로 돌려준다. 다른 티켓 경로로는 찾을 수 없다.
    const linkedAgain = await agent.call(retry, "POST", "/x", { params: { ticketId: ticket.id, transferId: id } });
    expect(linkedAgain.status).toBe(200);
    expect(linkedAgain.body.status).toBe("linked");
    const other = await projectTicket("다른 티켓");
    expect((await agent.call(retry, "POST", "/x", { params: { ticketId: other.id, transferId: id } })).status).toBe(404);
  });

  it("GitHub가 거절하면 미생성 확정, 일시 오류는 대기로 돌려 다시 시도한다", async () => {
    const ticket = await projectTicket("거절");
    const { reply } = await transfer(ticket);
    gh.state.createMode = "temporary";
    await expect(processTransfer(t.app, reply.body.id)).rejects.toThrow("GitHub 503");
    expect((await agent.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id } })).body).toMatchObject({ status: "queued", errorKind: "temporary", attempts: 1 });
    gh.state.createMode = "reject";
    expect(await processTransfer(t.app, reply.body.id)).toBe("not_created");
    gh.state.createMode = "ok";
    const view = await agent.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id } });
    expect(view.body).toMatchObject({ status: "not_created", errorKind: "rejected", can: ["retry"] });
  });

  it("후보가 불충분하면 관리자가 이슈를 지정해 수동 연결한다. 다른 티켓의 이슈는 안 된다", async () => {
    const ticket = await projectTicket("수동 연결");
    const { reply } = await transfer(ticket);
    gh.state.createMode = "timeout";
    await processTransfer(t.app, reply.body.id);
    gh.state.createMode = "ok";
    const manual = gh.addIssue(REPO, "사람이 만든 이슈");
    const taken = await admin.call(manualLink, "POST", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id }, body: { issueNumber: 1, reason: "확인" } });
    expect(taken.status).toBe(422);
    expect((await admin.call(manualLink, "POST", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id }, body: { issueNumber: 999, reason: "확인" } })).status).toBe(422);
    const linked = await admin.call(manualLink, "POST", "/x", { params: { ticketId: ticket.id, transferId: reply.body.id }, body: { issueNumber: manual.number, reason: "GitHub에서 직접 확인" } });
    expect(linked.body).toMatchObject({ status: "linked", linkKind: "manual", issue: { number: manual.number } });
  });
});

describe("웹훅과 진행 반영", () => {
  let ticketId = "";
  let transferId = "";
  let issueNumber = 0;

  beforeAll(async () => {
    const ticket = await projectTicket("웹훅 대상");
    ticketId = ticket.id;
    transferId = (await transfer(ticket)).reply.body.id;
    await processTransfer(t.app, transferId);
    issueNumber = (await agent.call(getTransfer, "GET", "/x", { params: { ticketId, transferId } })).body.issue.number;
  });

  it("서명이 틀리면 401, 모르는 설치와 처리 대상이 아닌 이벤트는 204, 같은 전달은 한 번만", async () => {
    const payload = { action: "closed", installation: { id: INSTALLATION }, repository: { id: 1 }, issue: { number: issueNumber } };
    expect((await signedWebhook("issues", payload, "d-bad", "wrong-secret-wrong-secret")).status).toBe(401);
    expect((await signedWebhook("issues", { ...payload, installation: { id: 1 } }, "d-unknown")).status).toBe(204);
    expect((await signedWebhook("star", payload, "d-star")).status).toBe(204);
    gh.issues(REPO).find((i) => i.number === issueNumber)!.state = "closed";
    expect((await signedWebhook("issues", payload, "d-1")).status).toBe(202);
    expect((await signedWebhook("issues", payload, "d-1")).status).toBe(204);
    expect(await processWebhook(t.app, "d-1")).toBe("processed");
    expect(await processWebhook(t.app, "d-1")).toBe("skipped");
    const view = await agent.call(getTransfer, "GET", "/x", { params: { ticketId, transferId } });
    expect(view.body.issue.state).toBe("closed");
    // 이슈가 닫혀도 고객 티켓 상태는 바뀌지 않는다.
    expect((await detail(agent, ticketId)).body.status).not.toBe("resolved");
    const [stored] = await t.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, "d-1"));
    expect(stored.subject).toEqual({ issueNumber });
  });

  it("GitHub가 연결을 확인한 PR만 반영하고, 병합된 PR이 있으면 연결을 해제할 수 없다", async () => {
    gh.setPull(REPO, { number: 50, title: "제목만 비슷한 PR", url: "u", state: "open", draft: false, mergedAt: null, closes: [] });
    expect((await signedWebhook("pull_request", { action: "opened", installation: { id: INSTALLATION }, repository: { id: 1 }, pull_request: { number: 50 } }, "d-2")).status).toBe(202);
    expect(await processWebhook(t.app, "d-2")).toBe("ignored");

    gh.setPull(REPO, { number: 51, title: "결제 버튼 고침", url: `https://github.test/${REPO}/pull/51`, state: "open", draft: true, mergedAt: null, closes: [issueNumber] });
    await signedWebhook("pull_request", { action: "opened", installation: { id: INSTALLATION }, repository: { id: 1 }, pull_request: { number: 51 } }, "d-3");
    expect(await processWebhook(t.app, "d-3")).toBe("processed");
    let view = await admin.call(getTransfer, "GET", "/x", { params: { ticketId, transferId } });
    expect(view.body.pullRequests).toEqual([{ number: 51, title: "결제 버튼 고침", url: `https://github.test/${REPO}/pull/51`, state: "open", draft: true, mergedAt: null }]);
    expect(view.body.can).toContain("unlink");

    const mergedAt = new Date().toISOString();
    gh.setPull(REPO, { number: 51, title: "결제 버튼 고침", url: `https://github.test/${REPO}/pull/51`, state: "merged", draft: false, mergedAt, closes: [issueNumber] });
    await signedWebhook("pull_request", { action: "closed", installation: { id: INSTALLATION }, repository: { id: 1 }, pull_request: { number: 51 } }, "d-4");
    await processWebhook(t.app, "d-4");
    view = await admin.call(getTransfer, "GET", "/x", { params: { ticketId, transferId } });
    expect(view.body.pullRequests[0]).toMatchObject({ state: "merged" });
    expect(view.body.can).not.toContain("unlink");
    expect((await admin.call(unlink, "POST", "/x", { params: { ticketId, transferId }, body: { reason: "잘못 연결" } })).status).toBe(409);
    const kinds = (await detail(agent, ticketId)).body.timeline.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["transfer_requested", "transfer_linked", "issue_state_changed", "pull_request_changed"]));
  });

  it("병합 PR이 없으면 관리자가 해제하고, 이슈는 닫지 않고 댓글만 남긴다. 그 뒤 다시 이관할 수 있다", async () => {
    const ticket = await projectTicket("잘못 연결");
    const id = (await transfer(ticket)).reply.body.id;
    await processTransfer(t.app, id);
    const before = await agent.call(getTransfer, "GET", "/x", { params: { ticketId: ticket.id, transferId: id } });
    expect((await agent.call(unlink, "POST", "/x", { params: { ticketId: ticket.id, transferId: id }, body: { reason: "다른 이슈" } })).status).toBe(403);
    const done = await admin.call(unlink, "POST", "/x", { params: { ticketId: ticket.id, transferId: id }, body: { reason: "다른 이슈" } });
    expect(done.body.status).toBe("unlinked");
    const issue = gh.issues(REPO).find((i) => i.number === before.body.issue.number)!;
    expect(issue.state).toBe("open");
    expect(issue.comments).toEqual(["unknot 티켓과의 연결을 해제했습니다."]);
    const after = await detail(agent, ticket.id);
    expect(after.body.development.resolutionPath).toBe("normal");
    expect(after.body.can).toContain("transfer");
  });

  it("코드 변경 티켓이 있는 주기는 QA 근거를 직접 기록할 수 없다", async () => {
    const project = await agent.call(getProject, "GET", "/x", { params: { projectId } });
    expect(project.body.cycle.checks.codeTickets).toBeGreaterThan(0);
    expect(project.body.cycle.confirmable).toBeNull();
  });

  it("GitHub에서 저장소 접근이 빠지면 새 이관을 막고 과거 이관은 남긴다", async () => {
    const removed = { action: "removed", installation: { id: INSTALLATION }, repositories_removed: [{ id: 1, full_name: REPO, private: true }], repositories_added: [] };
    expect((await signedWebhook("installation_repositories", removed, "d-5")).status).toBe(202);
    expect(await processWebhook(t.app, "d-5")).toBe("processed");
    const project = await agent.call(getProject, "GET", "/x", { params: { projectId } });
    expect(project.body.repository).toMatchObject({ fullName: REPO, usable: false });
    const ticket = await projectTicket("접근 철회 뒤");
    expect((await detail(agent, ticket.id)).body.can).not.toContain("transfer");
    const p = await agent.call(preview, "POST", "/x", { params: { ticketId: ticket.id }, body: { expectedVersion: ticket.version, title: "t", summary: "s" } });
    expect(p.status).toBe(409);
    expect(p.body.error.code).toBe("REPOSITORY_NOT_USABLE");
    expect((await agent.call(getTransfer, "GET", "/x", { params: { ticketId, transferId } })).body.status).toBe("linked");
  });
});
