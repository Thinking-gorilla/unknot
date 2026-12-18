import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as deploymentOverview } from "@/app/api/v1/projects/[projectId]/deployment-overview/route";
import { PUT as setMembers } from "@/app/api/v1/projects/[projectId]/members/route";
import { GET as releaseGroups } from "@/app/api/v1/projects/[projectId]/release-groups/route";
import { GET as candidates, PUT as setBranches } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/release-branches/route";
import { GET as deploymentOptions, PATCH as editPlan, POST as planAction } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/releases/[releaseId]/route";
import { GET as listPlans, POST as createPlan } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/releases/route";
import { POST as connectRepo } from "@/app/api/v1/projects/[projectId]/repositories/route";
import { GET as getLink } from "@/app/api/v1/projects/[projectId]/repositories/[repositoryId]/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as webhook } from "@/app/api/v1/webhooks/github/route";
import { deploymentRecords, githubInstallations, githubRepositories } from "@/server/db/schema";
import type { GitHubReleasePull } from "@/server/integrations/github";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { processWebhook } from "@/server/services/github";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";
import { fakeGitHub, WEBHOOK_SECRET } from "../helpers/github";

const t = createTestApp();
const gh = fakeGitHub();
const manager = client({ ip: "198.51.100.130" });
const repoOwner = client({ ip: "198.51.100.131" });
const reader = client({ ip: "198.51.100.132" });
const fullName = "acme/web";
const apiName = "acme/api";
const refs = { dev: "develop", stage: "preprod", prod: "main" };
const sha = (char: string) => char.repeat(40);
const pull = (number: number, values: Partial<GitHubReleasePull> = {}): GitHubReleasePull => ({
  number, headRefName: `feature/${number}`, headRefOid: sha("a"), baseRefName: refs.dev,
  title: `Feature ${number}`, state: "OPEN", isCrossRepository: false, ...values,
});
const picks = [{ number: 1, sha: sha("a") }, { number: 2, sha: sha("a") }];
let projectId: string;
let otherProjectId: string;
let repositoryId: string;
let apiRepositoryId: string;
let releaseProdId: string;
let deliveryCount = 1000;
let repoOwnerId: string;
let repoVersion: number;
let stageId: string;

beforeAll(async () => {
  await resetDb(t.db);
  t.app.github = gh.client;
  const org = await createOrganization(t.db, "릴리스");
  const password = "correct horse battery 9";
  let managerId = 0;
  let managerPublicId = "";
  let readerId = "";
  for (const [session, name, role] of [[manager, "manager", "admin"], [repoOwner, "repo", "agent"], [reader, "reader", "agent"]] as const) {
    const email = `${name}@release.test`;
    const user = await createHumanUser(t.db, { organizationId: org.id, email, name, password, role, allCustomers: role === "agent" });
    if (session === manager) {
      managerId = user.id;
      managerPublicId = user.publicId;
    }
    if (session === repoOwner) repoOwnerId = user.publicId;
    if (session === reader) readerId = user.publicId;
    expect((await session.call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  }
  projectId = (await manager.call(createProject, "POST", "/x", { body: { name: "릴리스 관리" } })).body.id;
  otherProjectId = (await manager.call(createProject, "POST", "/x", { body: { name: "다른 프로젝트" } })).body.id;
  expect((await manager.call(setMembers, "PUT", "/x", {
    params: { projectId }, body: { members: [
      { userId: managerPublicId, role: "owner" }, { userId: repoOwnerId, role: "member" }, { userId: readerId, role: "member" },
    ] },
  })).status).toBe(200);

  gh.installations.set(130, { accountLogin: "acme", repos: [
    { repoId: 130, fullName, isPrivate: true }, { repoId: 131, fullName: apiName, isPrivate: true },
  ], users: [] });
  gh.releaseBranches.set(fullName, [...Object.values(refs), "develop-next"]);
  gh.releaseBranches.set(apiName, Object.values(refs));
  gh.releasePulls.set(fullName, [
    pull(1), pull(2, { state: "MERGED" }), pull(3, { isCrossRepository: true }),
    pull(4, { baseRefName: refs.stage }), pull(5, { headRefName: refs.stage }), pull(6, { state: "CLOSED" }),
  ]);
  const [installation] = await t.db.insert(githubInstallations).values({
    organizationId: org.id, installationId: 130, accountLogin: "acme", accountType: "Organization", connectedBy: managerId,
  }).returning();
  const [repo, apiRepo] = await t.db.insert(githubRepositories).values([{
    organizationId: org.id, installationRef: installation.id, repoId: 130, fullName, isPrivate: true, allowed: true,
  }, {
    organizationId: org.id, installationRef: installation.id, repoId: 131, fullName: apiName, isPrivate: true, allowed: true,
  }]).returning();
  repositoryId = repo.publicId;
  apiRepositoryId = apiRepo.publicId;
});

afterAll(async () => { await t.close(); });

async function githubEvent(event: string, repoId: number, payload: Record<string, unknown>) {
  const delivery = `release-workflow-${++deliveryCount}`;
  const body = JSON.stringify({ installation: { id: 130 }, repository: { id: repoId }, ...payload });
  const response = await webhook(new Request(`${APP_URL}/api/v1/webhooks/github`, {
    method: "POST", body, headers: {
      "x-github-event": event, "x-github-delivery": delivery, "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`,
    },
  }));
  expect(response.status).toBe(202);
  return processWebhook(t.app, delivery);
}

async function deployment(repoId: number, version: string, state: "success" | "failure", commitSha: string, rollback = false, environment = "prod-canary", ref = version) {
  const id = deliveryCount + 1;
  t.advance(1000);
  expect(await githubEvent("deployment_status", repoId, {
    action: "created",
    deployment: { id, sha: commitSha, ref, environment, production_environment: environment === "prod-canary", task: rollback ? "rollback" : "deploy", payload: { version } },
    deployment_status: { id, state, created_at: t.app.now().toISOString() },
  })).toBe("processed");
  const [record] = await t.db.select().from(deploymentRecords).where(and(
    eq(deploymentRecords.externalId, `deployment_status:${id}`), eq(deploymentRecords.releaseVersion, version),
  ));
  return record;
}

const action = (releaseId: string, body: Record<string, unknown>, repo = repositoryId) =>
  manager.call(planAction, "POST", "/x", { params: { projectId, repositoryId: repo, releaseId }, body });

async function refreshPlan(releaseId: string, repo = repositoryId) {
  const page = await manager.call(listPlans, "GET", "/x", { params: { projectId, repositoryId: repo } });
  return page.body.items.find((item: { id: string }) => item.id === releaseId);
}

describe("저장소별 릴리스 계획", () => {
  it("저장소를 등록할 때 실제 브랜치 세 개를 확인하고 함께 저장한다", async () => {
    const connect = (releaseBranches: typeof refs) => manager.call(connectRepo, "POST", "/x", {
      params: { projectId }, body: { repositoryId, ownerIds: [repoOwnerId], releaseBranches },
    });
    expect((await connect({ ...refs, stage: "missing-stage" })).body.error.fields).toContainEqual({ field: "releaseBranches.stage", code: "NOT_ALLOWED" });
    expect((await connect({ ...refs, stage: refs.dev })).status).toBe(422);
    const linked = await connect(refs);
    expect(linked.status).toBe(201);
    expect(linked.body.releaseBranches).toEqual(refs);
    repoVersion = linked.body.version;
    expect((await manager.call(connectRepo, "POST", "/x", { params: { projectId: otherProjectId }, body: { repositoryId } })).status).toBe(201);
  });

  it("같은 저장소의 dev 후보를 보여 주고 stage와 prod의 릴리스 범위를 따로 저장한다", async () => {
    const params = { projectId, repositoryId };
    const listed = await repoOwner.call(candidates, "GET", "/x", { params });
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: { number: number }) => item.number)).toEqual([1, 2]);
    const body = { name: "v1.8", notes: "## 변경 사항\n- 검색 개선", branches: picks, expectedRepositoryVersion: repoVersion };
    expect((await reader.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "stage" } })).status).toBe(403);
    expect((await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "stage", branches: [{ number: 1, sha: sha("b") }] } })).body.error.code).toBe("RELEASE_CANDIDATE_CHANGED");
    expect((await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "stage", branches: [{ number: 3, sha: sha("a") }] } })).body.error.code).toBe("RELEASE_CANDIDATE_CHANGED");
    const stage = await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "stage" } });
    expect(stage.status).toBe(201);
    expect(stage.body).toMatchObject({ sourceBranch: refs.dev, targetBranch: refs.stage, version: 1, notes: body.notes });
    stageId = stage.body.id;
    const prod = await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "prod", branches: picks.slice(1) } });
    expect(prod.status).toBe(201);
    expect(prod.body).toMatchObject({ environment: "prod", targetBranch: refs.prod, branches: [{ number: 2, state: "merged" }] });
    expect((await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...body, environment: "stage" } })).body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
    expect((await manager.call(listPlans, "GET", "/x", { params: { ...params, projectId: otherProjectId } })).body.items).toEqual([]);
  });

  it("설정이 바뀌어도 기존 계획의 브랜치를 보존하고 동시 편집을 감지한다", async () => {
    const params = { projectId, repositoryId, releaseId: stageId };
    const configuration = { expectedVersion: repoVersion, releaseBranches: { ...refs, dev: "develop-next" } };
    expect((await repoOwner.call(setBranches, "PUT", "/x", { params, body: configuration })).status).toBe(403);
    expect((await manager.call(setBranches, "PUT", "/x", { params, body: configuration })).status).toBe(200);
    gh.releasePulls.set(fullName, [pull(1, { headRefOid: sha("b") })]);
    const edits = { name: "v1.8", notes: "## 변경 사항\n- 검색 개선\n- 운영 메모", branches: picks, expectedVersion: 1 };
    const edited = await repoOwner.call(editPlan, "PATCH", "/x", { params, body: edits });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ sourceBranch: refs.dev, targetBranch: refs.stage, notes: edits.notes, version: 2, branches: picks });
    expect((await repoOwner.call(editPlan, "PATCH", "/x", { params, body: edits })).body.error.code).toBe("VERSION_CONFLICT");
    expect((await manager.call(editPlan, "PATCH", "/x", { params: { ...params, projectId: otherProjectId }, body: edits })).status).toBe(404);
    const saved = await reader.call(listPlans, "GET", "/x?limit=1", { params });
    expect(saved.body.items).toHaveLength(1);
    expect(saved.body.nextCursor).toBeTruthy();
    const next = await reader.call(listPlans, "GET", `/x?limit=1&cursor=${encodeURIComponent(saved.body.nextCursor)}`, { params });
    expect(next.body.items).toEqual([expect.objectContaining({ id: stageId, notes: edits.notes })]);
  });

  it("QA한 PR이 수정되면 다시 확인하고 stage 범위를 줄일 때 사유를 남긴다", async () => {
    const params = { projectId, repositoryId };
    const repo = (await manager.call(getLink, "GET", "/x", { params })).body;
    const dev = repo.releaseBranches.dev;
    gh.releasePulls.set(fullName, [pull(11, { baseRefName: dev }), pull(12, { baseRefName: dev, state: "MERGED", headRefOid: sha("b") })]);
    const branches = [{ number: 11, sha: sha("a") }, { number: 12, sha: sha("b") }];
    const references = [{ kind: "configuration", ref: "search.enabled", reason: "배포 후 토글을 적용합니다." }];
    const draft = { name: "v2", notes: "검색 릴리스", groupName: "검색 개편", branches, references, expectedRepositoryVersion: repo.version };
    const stage = await repoOwner.call(createPlan, "POST", "/x", { params, body: { ...draft, environment: "stage" } });
    expect(stage.status).toBe(201);
    const passed = await action(stage.body.id, { action: "qa", status: "passed", note: "회귀 검증 완료", expectedVersion: stage.body.version });
    expect(passed.body.plan.qa).toMatchObject({ status: "passed", changes: [] });
    gh.releasePulls.set(fullName, [pull(11, { baseRefName: dev, headRefOid: sha("d") }), pull(12, { baseRefName: dev, state: "MERGED", headRefOid: sha("b") })]);
    t.advance(1000);
    await githubEvent("pull_request", 130, {
      action: "synchronize", pull_request: { number: 11, state: "open", head: { sha: sha("d") }, base: { ref: dev }, updated_at: t.app.now().toISOString() },
    });
    const changed = await refreshPlan(stage.body.id);
    expect(changed.qa).toMatchObject({ status: "stale", changes: [11] });
    const promotion = {
      ...draft, environment: "prod", branches: branches.slice(1), deploymentEnvironment: "prod-canary",
      fromStage: { id: changed.id, version: changed.version },
    };
    expect((await manager.call(createPlan, "POST", "/x", { params, body: promotion })).body.error.fields).toEqual([{ field: "promotionReason", code: "REQUIRED" }]);
    const prod = await manager.call(createPlan, "POST", "/x", { params, body: { ...promotion, promotionReason: "PR #11의 재검증을 대기합니다." } });
    expect(prod.status).toBe(201);
    expect(prod.body).toMatchObject({ qa: null, references, promotion: { stageId: changed.id, branches, reason: "PR #11의 재검증을 대기합니다." } });
    releaseProdId = prod.body.id;
  });

  it("실제 배포를 연결해 여러 저장소 실패와 롤백·재배포를 표시하고 반영된 후보를 구별한다", async () => {
    const otherParams = { projectId, repositoryId: apiRepositoryId };
    const apiLink = await manager.call(connectRepo, "POST", "/x", { params: { projectId }, body: { repositoryId: apiRepositoryId, releaseBranches: refs } });
    expect(apiLink.status).toBe(201);
    const apiPlan = await manager.call(createPlan, "POST", "/x", { params: otherParams, body: {
      name: "v2", groupName: "검색 개편", environment: "prod", deploymentEnvironment: "prod-canary", notes: "", branches: [],
      references: [{ kind: "tag", ref: "v2.0.0", reason: "직접 만든 릴리스 태그" }], expectedRepositoryVersion: apiLink.body.version,
    } });
    expect(apiPlan.status).toBe(201);
    const failing = await deployment(131, "v2-api", "failure", sha("a"));
    const linkedFailure = await action(apiPlan.body.id, { action: "deployment", deploymentId: failing.publicId, expectedVersion: apiPlan.body.version }, apiRepositoryId);
    expect(linkedFailure.body.plan.status).toBe("failed");

    const success = await deployment(130, "v2-web", "success", sha("c"));
    expect((await action(apiPlan.body.id, { action: "deployment", deploymentId: success.publicId, expectedVersion: linkedFailure.body.plan.version }, apiRepositoryId)).status).toBe(404);
    const prod = await refreshPlan(releaseProdId);
    const choices = await reader.call(deploymentOptions, "GET", "/x", { params: { projectId, repositoryId, releaseId: prod.id } });
    expect(choices.body).toMatchObject({ items: [{ id: success.publicId }], current: { id: success.publicId } });
    const link = { action: "deployment", deploymentId: success.publicId, expectedVersion: prod.version };
    expect((await action(prod.id, link)).body.error.code).toBe("RELEASE_DEPLOYMENT_EVIDENCE_REQUIRED");
    expect((await action(prod.id, { ...link, evidence: "실행 로그에서 PR #12와 설정 변경을 확인했습니다." })).body.plan.status).toBe("deployed");

    const grouped = await reader.call(releaseGroups, "GET", "/x", { params: { projectId } });
    expect(grouped.body.items).toMatchObject([{ name: "검색 개편", repositories: [
      { repositoryId: apiRepositoryId, stage: null, prod: { status: "failed" } },
      { repositoryId, stage: { status: "pending" }, prod: { status: "deployed" } },
    ] }]);
    gh.releasePulls.get(fullName)?.push(pull(13, { baseRefName: prod.sourceBranch, state: "MERGED", headRefOid: sha("a"), mergeCommit: { oid: sha("e") } }));
    gh.contains(fullName, sha("c"), [sha("e")]);
    const compared = await manager.call(candidates, "GET", `/x?releaseId=${prod.id}`, { params: { projectId, repositoryId } });
    expect(compared.body.items.filter((item: { alreadyDeployed: boolean }) => item.alreadyDeployed).map((item: { number: number }) => item.number)).toEqual([12, 13]);

    const rollback = await deployment(130, "v1-restored", "success", sha("a"), true);
    const rolled = await refreshPlan(prod.id);
    expect(rolled).toMatchObject({ status: "rolled_back", attempts: [{ id: success.publicId, rollback: { id: rollback.publicId } }] });
    const retry = await deployment(130, "v2-web-retry", "success", sha("d"));
    const ready = await action(prod.id, { action: "deployment", deploymentId: retry.publicId, expectedVersion: rolled.version, evidence: "재배포 결과를 대조했습니다." });
    expect(ready.body.plan).toMatchObject({ status: "deployed", attempts: [{ id: retry.publicId }, { rollback: { id: rollback.publicId } }] });
  });

  it("운영 핫픽스는 prod PR로 제한하고 dev에 병합된 PR로 재반영을 확인한다", async () => {
    const params = { projectId, repositoryId };
    const repo = (await manager.call(getLink, "GET", "/x", { params })).body;
    gh.releasePulls.set(fullName, [pull(41, { baseRefName: refs.prod }), pull(42, { baseRefName: repo.releaseBranches.dev, state: "MERGED" })]);
    const hotfix = await manager.call(createPlan, "POST", "/x", {
      params, body: { name: "v2.0.1", environment: "prod", kind: "hotfix", notes: "", branches: [{ number: 41, sha: sha("a") }], expectedRepositoryVersion: repo.version },
    });
    expect(hotfix.status).toBe(201);
    expect(hotfix.body).toMatchObject({ kind: "hotfix", sourceBranch: refs.prod, mergeBackBranch: repo.releaseBranches.dev });
    const data = { action: "merge_back", note: "동일 수정 반영 확인", expectedVersion: hotfix.body.version };
    expect((await action(hotfix.body.id, { ...data, number: 41 })).status).toBe(422);
    expect((await action(hotfix.body.id, { ...data, number: 42 })).body.plan.mergeBack).toMatchObject({ number: 42, note: data.note });
  });

  it("환경별 실제 배포와 최신 실패를 구분하고 현재 검증·운영 배포의 릴리스 노트를 표시한다", async () => {
    const params = { projectId, repositoryId };
    const repo = (await manager.call(getLink, "GET", "/x", { params })).body;
    await deployment(130, "dev-1", "success", sha("a"), false, "development", "refs/heads/feature/dev-preview");
    const stage = await deployment(130, "stage-1", "success", sha("b"), false, "qa-preview", "refs/tags/stage-1");
    const prod = await deployment(130, "prod-1", "success", sha("c"), false, "prod-canary", "refs/tags/prod-1");
    for (const entry of [
      { environment: "stage", deploymentEnvironment: "qa-preview", record: stage, notes: "검증 결과와 체크리스트" },
      { environment: "prod", deploymentEnvironment: "prod-canary", record: prod, notes: "운영 변경 사항" },
    ]) {
      const plan = await manager.call(createPlan, "POST", "/x", { params, body: {
        name: `배포 현황 ${entry.environment}`, environment: entry.environment, deploymentEnvironment: entry.deploymentEnvironment,
        notes: entry.notes, branches: [], references: [{ kind: "tag", ref: entry.record.releaseVersion, reason: "태그 배포" }],
        expectedRepositoryVersion: repo.version,
      } });
      expect(plan.status).toBe(201);
      const linked = await action(plan.body.id, { action: "deployment", deploymentId: entry.record.publicId, expectedVersion: plan.body.version, evidence: "배포 결과를 확인했습니다." });
      expect(linked.status).toBe(200);
    }
    const failure = await deployment(130, "stage-failed", "failure", sha("d"), false, "QA-PREVIEW", "refs/heads/hotfix/stage");
    const overview = (id = projectId) => reader.call(deploymentOverview, "GET", "/x", { params: { projectId: id } });
    const first = await overview();
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.items).toContainEqual(expect.objectContaining({
      repository: expect.objectContaining({ id: repositoryId }), environments: {
        dev: expect.objectContaining({ current: expect.objectContaining({ ref: "refs/heads/feature/dev-preview" }), releaseNotes: [] }),
        stage: expect.objectContaining({
          configuredBranch: refs.stage, current: expect.objectContaining({ id: stage.publicId, ref: "refs/tags/stage-1", version: "stage-1" }),
          latest: expect.objectContaining({ id: failure.publicId, result: "failure" }),
          releaseNotes: [expect.objectContaining({ notes: "검증 결과와 체크리스트" })],
        }),
        prod: expect.objectContaining({ current: expect.objectContaining({ id: prod.publicId, ref: "refs/tags/prod-1" }),
          releaseNotes: [expect.objectContaining({ notes: "운영 변경 사항" })] }),
      },
    }));
    expect((await overview(otherProjectId)).status).toBe(404);
    const other = await manager.call(deploymentOverview, "GET", "/x", { params: { projectId: otherProjectId } });
    expect(other.body.items[0].environments.prod.releaseNotes).toEqual([]);
    const rollback = await deployment(130, "prod-previous", "success", sha("a"), true);
    const after = await overview();
    expect(after.body.items.find((item: { repository: { id: string } }) => item.repository.id === repositoryId).environments.prod)
      .toMatchObject({ current: { id: rollback.publicId, kind: "rollback" }, releaseNotes: [] });
  });
});
