import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as connectRepository } from "@/app/api/v1/projects/[projectId]/repositories/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as linkIssue } from "@/app/api/v1/tickets/[ticketId]/github-transfers/link-analysis-issue/route";
import { POST as preview } from "@/app/api/v1/tickets/[ticketId]/github-transfers/preview/route";
import { POST as requestTransfer } from "@/app/api/v1/tickets/[ticketId]/github-transfers/route";
import { POST as message } from "@/app/api/v1/tickets/[ticketId]/messages/route";
import { PATCH as patchTicket } from "@/app/api/v1/tickets/[ticketId]/route";
import { GET as getTriage } from "@/app/api/v1/tickets/[ticketId]/triage/route";
import { POST as rerun } from "@/app/api/v1/tickets/[ticketId]/triage/runs/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { customers, githubInstallations, githubRepositories, knowledgeArticles, tickets, triageRuns } from "@/server/db/schema";
import type { TriageInput } from "@/server/integrations/ai";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processTriage } from "@/server/services/ai-triage";
import { processTransfer } from "@/server/services/github";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";
import { fakeGitHub } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
const admin = client({ ip: "198.51.100.81" });
const requester = client({ ip: "198.51.100.82" });
const repoNames = ["acme/orders-api", "acme/web", "acme/unrelated"];
const repositoryIds: string[] = [];
const inputs: TriageInput[] = [];
let projectId: string;
let existingIssue: number;
let counter = 0;
const key = () => ({ "idempotency-key": `analysis-routing-${++counter}` });
const triage = (ticketId: string) => admin.call(getTriage, "GET", "/x", { params: { ticketId } });
t.app.github = gh.client;
t.app.ai = {
  model: "fake-analysis",
  async recommend(input) {
    inputs.push(input);
    const matches = input.context?.repositories ?? [];
    const category = input.title.includes("사용 절차") ? "process" : "suspected_bug";
    return {
      type: "bug", teamKey: null, confidence: 0.6, rationale: "주문 조회 기능을 확인합니다.",
      analysis: {
        category, cause: "엑셀 내보내기 처리 문제로 추정됩니다.", solution: "주문 조회의 내보내기 설정을 확인합니다.",
        checks: ["주문 조회와 다운로드 결과 비교"], question: "같은 조건에서 다시 나타나나요?",
        draftTitle: "주문 조회 엑셀 파일 확인", draftSummary: "엑셀 파일에 조회 결과가 표시되는지 확인합니다.",
        repositories: [{ key: "invented_repo", role: "primary", reason: "미등록 저장소" }, ...matches.map(({ key, name }) => ({
          key, role: name === repoNames[0] ? "primary" as const : "check" as const, reason: "주문 조회 담당 기능을 근거로 확인합니다.",
        }))],
        issueKeys: [...(input.context?.issues.map((issue) => issue.key) ?? []), "invented_issue"],
        knowledgeKeys: [...(input.context?.knowledge.map((item) => item.key) ?? []), "invented_doc"],
      },
    };
  },
};

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "AI 이관 시험");
  const [customer] = await t.db.insert(customers).values({ organizationId: org.id, name: "시험 고객", aiTriageEnabled: true }).returning();
  const password = "correct horse battery 9";
  const owner = await createHumanUser(t.db, { organizationId: org.id, name: "운영 관리자", email: "admin@routing.test", password, role: "admin" });
  await createHumanUser(t.db, { organizationId: org.id, name: "시험 요청자", email: "requester@routing.test", password, role: "customer", customerId: customer.id });
  expect((await admin.call(login, "POST", "/x", { body: { email: owner.email, password } })).status).toBe(200);
  expect((await requester.call(login, "POST", "/x", { body: { email: "requester@routing.test", password } })).status).toBe(200);
  const installationId = 4720;
  const repositories = repoNames.map((fullName, index) => ({ fullName, repoId: index + 1, isPrivate: true }));
  gh.installations.set(installationId, { accountLogin: "acme", users: ["octo"], repos: repositories });
  const [installation] = await t.db.insert(githubInstallations).values({
    organizationId: org.id, installationId, accountLogin: "acme", accountType: "Organization", connectedBy: owner.id,
  }).returning();
  const project = await admin.call(createProject, "POST", "/x", { body: { name: "주문 목록" } });
  expect(project.status).toBe(201);
  projectId = project.body.id;
  for (const [index, data] of repositories.entries()) {
    const [repo] = await t.db.insert(githubRepositories).values({
      organizationId: org.id, installationRef: installation.id, allowed: true, ...data,
    }).returning();
    repositoryIds.push(repo.publicId);
    if (index >= 2) continue;
    const label = index === 0 ? "BE" : "FE";
    const routingNotes = index === 0 ? "주문 조회·엑셀 내보내기 /api/orders" : "주문 검색 화면";
    const result = await admin.call(connectRepository, "POST", "/x", {
      params: { projectId }, body: { repositoryId: repo.publicId, label, routingNotes },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body.routingNotes).toBe(routingNotes);
  }
  existingIssue = gh.addIssue(repoNames[0], "주문 조회 엑셀 출력", "모델로 전달하지 않는 이슈 본문").number;
  gh.addIssue(repoNames[2], "주문 조회 엑셀 출력");
  await t.db.insert(knowledgeArticles).values(["public", "internal"].map((audience) => ({
    organizationId: org.id, title: "주문 엑셀 안내", slug: `orders-${audience}`, body: `문서 내용 ${audience}`,
    audience: audience as "public" | "internal", status: "published" as const,
    createdBy: owner.id, updatedBy: owner.id, publishedBy: owner.id, publishedAt: new Date(),
  })));
});
afterAll(t.close);

async function withAnalysis(title: string) {
  const created = await requester.call(createTicket, "POST", "/x", {
    body: { type: "service_request", title, body: "주문 조회 엑셀 결과를 확인해 주세요. 고객 연락처 receiver@routing.test" },
    headers: key(),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const ticketId: string = created.body.id;
  const params = { ticketId };
  const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, ticketId));
  const [initial] = await t.db.select().from(triageRuns).where(eq(triageRuns.ticketId, ticket.id));
  expect(await processTriage(t.app, initial.publicId)).toBe("succeeded");
  const patch = await admin.call(patchTicket, "PATCH", "/x", { params, body: { expectedVersion: created.body.version, projectId } });
  expect(patch.status, JSON.stringify(patch.body)).toBe(200);
  const queued = (await triage(ticketId)).body.runs[0];
  expect(queued).toMatchObject({ status: "queued" });
  expect(queued.id).not.toBe(initial.publicId);
  expect(await processTriage(t.app, queued.id)).toBe("succeeded");
  return { params, version: patch.body.version as number, runId: queued.id as string, number: patch.body.number as string };
}

it("프로젝트의 담당 기능과 공개 근거만 AI에 보내고, 기존 GitHub 이슈를 중복 생성 없이 연결한다", async () => {
  const { params, version, runId } = await withAnalysis("주문 조회 엑셀 오류");
  const modelInput = JSON.stringify(inputs.at(-1));
  expect(modelInput).toContain("/api/orders");
  expect(modelInput).not.toMatch(/receiver@|acme\/unrelated|문서 내용 internal|모델로 전달하지 않는 이슈 본문/);
  const view = await triage(params.ticketId);
  expect(view.body.runs[0].analysis).toMatchObject({
    current: true, category: "suspected_bug", repositories: expect.arrayContaining([{ id: repositoryIds[0], label: "BE", fullName: repoNames[0], role: "primary", reason: "주문 조회 담당 기능을 근거로 확인합니다." }]),
    issues: [{ repositoryId: repositoryIds[0], number: existingIssue, linkedTicket: null }],
    references: [{ slug: "orders-public" }],
  });
  expect(view.body.runs[0].analysis.repositories).toHaveLength(2);
  expect((await requester.call(getTriage, "GET", "/x", { params })).status).toBe(403);
  const request = { params, body: { expectedVersion: version, runId, repositoryId: repositoryIds[0], issueNumber: existingIssue } };
  const linked = await admin.call(linkIssue, "POST", "/x", request);
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
  expect(linked.body).toMatchObject({ status: "linked", issue: { number: existingIssue } });
  const repeated = await admin.call(linkIssue, "POST", "/x", request);
  expect(repeated.body.id).toBe(linked.body.id);
  expect(gh.state.created).toBe(0);

  const duplicate = await withAnalysis("주문 조회 엑셀 중복");
  const candidate = (await triage(duplicate.params.ticketId)).body.runs[0].analysis.issues[0];
  expect(candidate.linkedTicket).toMatchObject({ id: params.ticketId, number: expect.stringMatching(/^TKT-/) });
  const claimed = await admin.call(linkIssue, "POST", "/x", {
    params: duplicate.params, body: { ...request.body, expectedVersion: duplicate.version, runId: duplicate.runId },
  });
  expect(claimed.body.error.fields).toEqual([{ field: "issueNumber", code: "IN_USE" }]);
});

it("미리보기를 승인한 저장소마다 한 번씩 등록하고, 이전 실행의 초안은 거절한다", async () => {
  const { params, version, runId } = await withAnalysis("주문 조회 엑셀 새 문제");
  const draft = {
    expectedVersion: version, title: "주문 조회 엑셀", summary: "검토한 내용", analysisRunId: runId,
    suggestedRepositoryId: repositoryIds[0], repositoryId: repositoryIds[1],
  };
  const missing = await admin.call(preview, "POST", "/x", { params, body: draft });
  expect(missing.body.error.fields).toEqual([{ field: "routingReason", code: "REQUIRED" }]);
  const reason = "화면의 내려받기 동작을 먼저 수정합니다.";
  const first = await admin.call(preview, "POST", "/x", { params, body: { ...draft, routingReason: reason } });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body.body).toContain(draft.summary);
  expect(first.body.body).not.toMatch(/receiver@|화면의 내려받기 동작/);
  expect(gh.state.created).toBe(0);
  const request = { params, body: { previewId: first.body.previewId }, headers: key() };
  const created = await admin.call(requestTransfer, "POST", "/x", request);
  expect(created.status, JSON.stringify(created.body)).toBe(202);
  const repeat = await admin.call(requestTransfer, "POST", "/x", request);
  expect(repeat.body.id).toBe(created.body.id);
  await processTransfer(t.app, created.body.id);
  expect(gh.state.created).toBe(1);

  const view = await triage(params.ticketId);
  expect(view.body.routingDecisions).toMatchObject([{ runId, repository: repoNames[1], reason }]);
  const [ticket] = await t.db.select().from(tickets).where(eq(tickets.publicId, params.ticketId));
  const second = await admin.call(preview, "POST", "/x", { params, body: { ...draft, expectedVersion: ticket.version, repositoryId: repositoryIds[0] } });
  expect(second.status, JSON.stringify(second.body)).toBe(200);
  const next = await admin.call(rerun, "POST", "/x", { params, headers: key() });
  expect(next.status).toBe(202);
  const stale = await admin.call(requestTransfer, "POST", "/x", { params, body: { previewId: second.body.previewId }, headers: key() });
  expect(stale.body.error.code).toBe("PREVIEW_STALE");
  await processTriage(t.app, next.body.id);
  const fresh = await admin.call(preview, "POST", "/x", { params, body: { ...draft, analysisRunId: next.body.id, expectedVersion: ticket.version, repositoryId: repositoryIds[0] } });
  expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
  const extra = await admin.call(requestTransfer, "POST", "/x", { params, body: { previewId: fresh.body.previewId }, headers: key() });
  expect(extra.status, JSON.stringify(extra.body)).toBe(202);
  await processTransfer(t.app, extra.body.id);
  expect(gh.state.created).toBe(2);
});

it("업무 절차 분석에서는 안내와 확인 사항을 남기며 요청자 후속 설명이 오면 이전 분석을 표시한다", async () => {
  const { params, runId } = await withAnalysis("주문 조회 엑셀 사용 절차");
  expect((await triage(params.ticketId)).body.runs[0].analysis).toMatchObject({ current: true, category: "process", draft: null, repositories: [] });
  const reply = await requester.call(message, "POST", "/x", {
    params, headers: key(), body: { visibility: "public", body: "다른 브라우저에서도 같은 결과입니다. receiver@routing.test" },
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  expect((await triage(params.ticketId)).body.runs[0]).toMatchObject({ id: runId, analysis: { current: false } });
  const next = await admin.call(rerun, "POST", "/x", { params, headers: key() });
  await processTriage(t.app, next.body.id);
  expect(inputs.at(-1)?.body).toContain("다른 브라우저에서도 같은 결과입니다.");
  expect(inputs.at(-1)?.body).not.toContain("receiver@routing.test");
});
