import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { createDatabase } from "../../../../src/server/db/client";
import { runMigrations } from "../../../../src/server/db/migrate";
import { SEED_PASSWORD, runSeed } from "../../../../src/server/db/seed";
import { approvalPolicies, githubInstallations, githubRepositories, projectMembers, projectRepositories, projects, serviceSubtypes, users } from "../../../../src/server/db/schema";
import { createHumanUser } from "../../../../src/server/services/accounts";
import { temporaryPostgres } from "./postgres.mjs";

const { values } = parseArgs({ options: { port: { type: "string", default: "18081" }, output: { type: "string" } } });
const port = Number(values.port);
if (!values.output || !Number.isInteger(port) || port <= 0 || port > 65_535) {
  throw new Error("--output <회차 폴더>와 유효한 --port를 입력하세요.");
}
const origin = `http://localhost:${port}`;
const source = "develop";
const branches = [source, "preprod", "main"];
const repoName = "unknot-qa/release-fixture";
const pull = {
  number: 1, title: "QA 릴리즈 후보", state: "MERGED", baseRefName: source,
  headRefName: "feature/qa-release", headRefOid: "a".repeat(40), isCrossRepository: false, mergeCommit: { oid: "b".repeat(40) },
};

// Only the local release workflow is implemented. Other GitHub requests fail locally.
const github = createServer(async (req, res) => {
  function send(status: number, data: unknown) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  }
  if (req.method === "POST" && req.url === "/app/installations/1/access_tokens") {
    send(201, { token: "local-fixture", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    return;
  }
  if (req.method !== "POST" || req.url !== "/graphql") {
    send(404, { message: "지원하지 않는 로컬 GitHub 요청" });
    return;
  }
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const { variables = {} } = JSON.parse(Buffer.concat(chunks).toString());
    if (`${variables.owner}/${variables.name}` !== repoName) {
      send(404, { message: "시험 저장소를 찾을 수 없습니다." });
      return;
    }
    const repository: Record<string, unknown> = {};
    if (typeof variables.base === "string") {
      repository.pullRequests = { nodes: variables.base === source ? [pull] : [], pageInfo: { hasNextPage: false, endCursor: null } };
    }
    for (const [key, value] of Object.entries(variables)) {
      if (/^ref\d+$/.test(key)) {
        const name = String(value).replace(/^refs\/heads\//, "");
        repository[key] = branches.includes(name) ? { name } : null;
      }
      if (/^number\d+$/.test(key)) repository[key.replace("number", "pr")] = value === pull.number ? pull : null;
    }
    send(200, { data: { repository } });
  } catch {
    send(400, { message: "잘못된 로컬 GitHub 요청" });
  }
});

async function seed(url: string) {
  await runMigrations(url);
  await runSeed(url);
  const { db, close } = createDatabase(url);
  try {
    return await db.transaction(async (tx) => {
      const [admin] = await tx.select().from(users).where(eq(users.email, "admin@unknot.test"));
      const organizationId = admin.organizationId;
      for (const [email, name] of [["qa-demo@unknot.test", "QA 담당자"], ["dev-demo@unknot.test", "QA 비참여자"]]) {
        await createHumanUser(tx, { organizationId, email, name, role: "agent", allCustomers: true, password: SEED_PASSWORD });
      }
      const [subtype] = await tx.insert(serviceSubtypes).values({ organizationId, code: "qa_access", name: "QA 권한 승인" }).returning();
      await tx.insert(approvalPolicies).values({ organizationId, subtypeId: subtype.id, approverUserId: admin.id });
      const [project] = await tx.insert(projects).values({ organizationId, name: "QA 릴리즈 프로젝트" }).returning();
      await tx.insert(projectMembers).values({ projectId: project.id, userId: admin.id, role: "owner" });
      const [installation] = await tx.insert(githubInstallations).values({
        organizationId, installationId: 1, accountLogin: "unknot-qa", accountType: "Organization", connectedBy: admin.id,
      }).returning();
      const [repository] = await tx.insert(githubRepositories).values({
        organizationId, installationRef: installation.id, repoId: 1, fullName: repoName, isPrivate: true, allowed: true,
      }).returning();
      await tx.insert(projectRepositories).values({
        organizationId, projectId: project.id, repositoryId: repository.id, label: "QA 저장소", createdBy: admin.id,
        devBranch: source, stageBranch: "preprod", prodBranch: "main",
      });
      return { projectId: project.publicId, repositoryId: repository.publicId, repoName };
    });
  } finally {
    await close();
  }
}

async function main(output: string) {
  const children: ChildProcess[] = [];
  const appDir = await mkdtemp(join(tmpdir(), "unknot-qa-web-"));
  let postgres: Awaited<ReturnType<typeof temporaryPostgres>> | undefined;
  let stopped = false;
  const interrupt = () => { stopped = true; };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    // Keep the serving build separate from the next pnpm build in the full QA run.
    await cp(".next/standalone", appDir, { recursive: true, verbatimSymlinks: true, filter: (path) => !basename(path).startsWith(".env") });
    await cp(".next/static", join(appDir, ".next/static"), { recursive: true });
    await cp("public", join(appDir, "public"), { recursive: true });
    postgres = await temporaryPostgres();
    const ids = await seed(postgres.url);
    github.listen(0, "127.0.0.1");
    await once(github, "listening");
    const githubPort = (github.address() as AddressInfo).port;
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const healthToken = randomBytes(24).toString("hex");
    // Explicit empty values prevent dotenv/Next from loading local integration credentials.
    const env = {
      ...process.env, NODE_ENV: "production", DATABASE_URL: postgres.url, APP_URL: origin, BUILD_ID: "qa-fixture",
      PORT: String(port), HOSTNAME: "127.0.0.1",
      AUTH_SECRET: randomBytes(32).toString("hex"), HEALTH_TOKEN: healthToken, SMTP_URL: "",
      STORAGE_ENDPOINT: "", STORAGE_PUBLIC_ENDPOINT: "", STORAGE_BUCKET: "", STORAGE_ACCESS_KEY_ID: "", STORAGE_SECRET_ACCESS_KEY: "",
      TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "", ANTHROPIC_API_KEY: "",
      GITHUB_API_URL: `http://127.0.0.1:${githubPort}`, GITHUB_APP_PRIVATE_KEY: privateKey, GITHUB_APP_ID: "1",
      GITHUB_APP_SLUG: "unknot-qa-fixture", GITHUB_CLIENT_ID: "qa-fixture", GITHUB_CLIENT_SECRET: "qa-fixture", GITHUB_WEBHOOK_SECRET: randomBytes(24).toString("hex"),
    };
    children.push(spawn(process.execPath, [join(appDir, "server.js")], { env, stdio: "inherit" }));
    children.push(spawn(process.execPath, ["--import", "tsx", "src/worker/index.ts"], { env, stdio: "inherit" }));
    const exited = Promise.race(children.map((child) => once(child, "exit")));
    for (let attempt = 0; attempt < 60 && !stopped; attempt++) {
      if (children.some(({ exitCode, signalCode }) => exitCode !== null || signalCode !== null)) throw new Error("시험 웹 또는 워커가 종료되었습니다.");
      const health = await fetch(`${origin}/api/v1/health`, {
        headers: { authorization: `Bearer ${healthToken}` }, redirect: "manual", signal: AbortSignal.timeout(1_000),
      }).then((response) => response.json()).catch(() => null);
      if (health?.status === "ok" && health.buildId === env.BUILD_ID) {
        await mkdir(output, { recursive: true });
        const manifest = join(output, "fixture.json");
        await writeFile(manifest, JSON.stringify({ origin, ...ids, releasePath: `/ops/projects/${ids.projectId}/repositories/${ids.repositoryId}?tab=releases` }, null, 2) + "\n", { flag: "wx" });
        console.log(`로컬 시험 픽스처 준비 완료 ${origin} · ${manifest}`);
        const exit = await Promise.race([exited, new Promise((resolve) => {
          process.once("SIGINT", () => resolve(null));
          process.once("SIGTERM", () => resolve(null));
        })]);
        if (exit) throw new Error("시험 웹 또는 워커가 예기치 않게 종료되었습니다.");
        return;
      }
      await setTimeout(1_000);
    }
    if (!stopped) throw new Error("시험 웹과 워커가 준비되지 않았습니다. pnpm build 결과와 포트를 확인하세요.");
  } finally {
    for (const child of children) child.kill("SIGTERM");
    github.close();
    try {
      postgres?.close();
    } finally {
      await rm(appDir, { recursive: true, force: true });
    }
  }
}

void main(values.output).catch((error: Error) => { console.error(error.message); process.exitCode = 1; });
