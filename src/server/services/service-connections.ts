import Anthropic from "@anthropic-ai/sdk";
import { and, eq, ne } from "drizzle-orm";
import { createPrivateKey } from "node:crypto";
import { z } from "zod";
import { GITHUB_EVENTS, GITHUB_PERMISSIONS, type CheckError, type JiraProjectView, type ServiceName, type ServicesView, type ServiceView } from "@/lib/services";
import { JiraError, jiraClient } from "../../../packages/cli/src/shared/jira";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { githubInstallations, projects, serviceConnections } from "../db/schema";
import { fail, invalid, logError } from "../http/errors";
import { openSecrets, personalToken, refreshConnections, sealSecrets, serviceEnv, type Secrets, type ServiceRow } from "../integrations/connections";
import { createGitHub, GitHubError, inspectApp, inspectToken } from "../integrations/github";
import { randomToken } from "../security/keys";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { connectAccount, dropTokenAccount } from "./github";
import { listAgentTools } from "./local-agents";

/** 외부 서비스 연결(API 명세 26장, 코드·상태 정의서 22장). 확인에 성공한 값만 저장하고 비밀값은 내보내지 않는다. */
export const SERVICES = ["github", "jira", "anthropic"] as const;
const secret = (max = 500) => z.string().trim().min(1).max(max).optional();
const expectedVersion = z.number().int().min(0);
export const githubInput = z.strictObject({
  expectedVersion,
  appId: z.string().trim().regex(/^\d{1,20}$/),
  clientId: z.string().trim().regex(/^[\w.-]{1,100}$/),
  clientSecret: secret(),
  privateKey: secret(10_000),
  webhookSecret: z.string().trim().min(16).max(200).optional(),
});
export const githubTokenInput = z.strictObject({ expectedVersion, token: z.string().trim().max(500).regex(/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/) });
export const jiraInput = z.strictObject({
  expectedVersion,
  // 서버가 이 주소로 요청을 보낸다. 임의의 호스트를 받지 않는다.
  site: z.string().trim().toLowerCase().transform((v) => v.replace(/\/+$/, "")).pipe(z.string().regex(/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/)),
  email: z.string().trim().max(254).pipe(z.email()),
  token: secret(2000),
});
export const anthropicInput = z.strictObject({ expectedVersion, apiKey: secret(), model: z.string().trim().regex(/^[\w.:-]{1,100}$/) });
export const disconnectInput = z.strictObject({ expectedVersion });
const jiraKeys = z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,49}$/)).max(20);
export const jiraKeysInput = z.strictObject({ expectedKeys: jiraKeys, keys: jiraKeys });
type Config = ServiceView["config"];

export function serviceOf(value: string): ServiceName {
  const service = SERVICES.find((item) => item === value);
  if (!service) throw fail("RESOURCE_NOT_FOUND");
  return service;
}

async function rowOf(db: Db, actor: Actor, service: ServiceName, lock = false) {
  const query = db.select().from(serviceConnections).where(and(eq(serviceConnections.organizationId, actor.organizationId), eq(serviceConnections.service, service)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

/** 환경 파일에 있는 연결 값. 하나라도 비면 연결하지 않은 것으로 본다. */
function fromEnv(app: App, service: ServiceName): Config | null {
  const env = app.env;
  if (service === "jira") return env.JIRA_URL && env.JIRA_EMAIL && env.JIRA_TOKEN ? { site: env.JIRA_URL, email: env.JIRA_EMAIL } : null;
  if (service === "anthropic") return env.ANTHROPIC_API_KEY ? { model: env.AI_TRIAGE_MODEL } : null;
  return env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_WEBHOOK_SECRET
    ? { appId: env.GITHUB_APP_ID, slug: env.GITHUB_APP_SLUG, clientId: env.GITHUB_CLIENT_ID, webhook: true }
    : null;
}

function view(app: App, service: ServiceName, row: ServiceRow | undefined): ServiceView {
  const stored = row?.secretSealed ? row : undefined;
  const env = stored ? null : fromEnv(app, service);
  const readable = !stored || openSecrets(app, stored) !== null;
  return {
    service,
    source: stored ? "settings" : env ? "env" : null,
    config: stored ? (stored.config as Config) : (env ?? {}),
    version: row?.version ?? 0,
    checkedAt: stored?.checkedAt?.toISOString() ?? null,
    checkError: readable ? ((stored?.checkError as CheckError | null | undefined) ?? null) : "unreadable",
  };
}

/** 서비스에 실제로 물어본다. 성공하면 화면에 보일 값을 함께 준다. */
async function verify(app: App, service: ServiceName, config: Config, secrets: Secrets): Promise<{ error: CheckError } | { error: null; config: Config }> {
  const env = serviceEnv(app, service, config, secrets);
  try {
    if (service === "github" && config.mode === "token") return { error: null, config: { mode: "token", ...(await inspectToken(env, secrets.token)) } };
    if (service === "github") {
      const info = await inspectApp(env);
      if (info.clientId && info.clientId !== config.clientId) return { error: "rejected" };
      const missing = Object.entries(GITHUB_PERMISSIONS)
        .filter(([name, level]) => !(info.permissions[name] === level || info.permissions[name] === "write"))
        .map(([name, level]) => `${name}:${level}`);
      if (config.webhook) missing.push(...GITHUB_EVENTS.filter((event) => !info.events.includes(event)).map((event) => `event:${event}`));
      return { error: null, config: { ...config, slug: info.slug, missing } };
    }
    if (service === "jira") return { error: null, config: { ...config, account: (await jiraClient(env).myself()).slice(0, 200) } };
    // 모델 정보만 읽는다. 토큰을 쓰지 않는다.
    await new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 15_000, maxRetries: 1 }).models.retrieve(config.model!);
    return { error: null, config };
  } catch (error) {
    logError(`[services] ${service} 연결 확인 실패`, error);
    if (error instanceof Anthropic.NotFoundError) return { error: "model" };
    return { error: refused(error) ? "rejected" : "unreachable" };
  }
}
function refused(error: unknown) {
  const status = error instanceof JiraError || error instanceof GitHubError || error instanceof Anthropic.APIError ? error.status : undefined;
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}
const FAILURE = { rejected: "SERVICE_REJECTED", model: "SERVICE_MODEL_UNKNOWN", unreachable: "SERVICE_UNREACHABLE", unreadable: "SERVICE_REJECTED" } as const;

/** 설치는 App에 묶여 있다. 연결된 설치가 있으면 다른 App으로 바꾸지 못한다. */
async function assertAppFree(db: Db, actor: Actor, before: string | undefined, after: string | undefined) {
  if (!before || before === after) return;
  const [used] = await db.select({ id: githubInstallations.id }).from(githubInstallations)
    .where(and(eq(githubInstallations.organizationId, actor.organizationId), ne(githubInstallations.status, "removed"))).limit(1);
  if (used) throw fail("SERVICE_IN_USE");
}

async function save(app: App, actor: Actor, service: ServiceName, version: number, config: Config, given: Record<string, string | undefined>, sameAccount: (old: Config) => boolean, requestId: string,
  /** 확인한 값으로 저장과 같은 트랜잭션에서 할 일을 준비한다. */
  prepare?: (config: Config) => Promise<(tx: Tx, now: Date) => Promise<void>>) {
  const before = await rowOf(app.db, actor, service);
  if ((before?.version ?? 0) !== version) throw fail("VERSION_CONFLICT");
  const current = view(app, service, before);
  // 비운 칸은 같은 계정일 때만 저장된 값을 이어 쓴다.
  const kept = before?.secretSealed && sameAccount(before.config as Config) ? openSecrets(app, before) : null;
  const secrets: Secrets = {};
  for (const [key, value] of Object.entries(given)) {
    const next = value ?? kept?.[key];
    if (!next) throw invalid(key, "REQUIRED");
    secrets[key] = next;
  }
  // 개인 토큰으로 바꿀 때는 App 설치를 끊지 않아도 된다. 저장소 연결을 토큰 쪽으로 옮긴다.
  const swap = service === "github" && config.mode !== "token";
  if (swap) await assertAppFree(app.db, actor, current.config.appId, config.appId);
  const result = await verify(app, service, config, secrets);
  if (result.error) throw fail(FAILURE[result.error]);
  const also = await prepare?.(result.config);
  await app.db.transaction(async (tx) => {
    // 확인하는 동안 다른 관리자가 저장했을 수 있다.
    if (swap) await assertAppFree(tx, actor, current.config.appId, config.appId);
    const now = app.now();
    const values = { config: result.config, secretSealed: sealSecrets(app, secrets), checkedAt: now, checkError: null, updatedBy: actor.userId, updatedAt: now };
    const [saved] = before
      ? await tx.update(serviceConnections).set({ ...values, version: version + 1 })
          .where(and(eq(serviceConnections.id, before.id), eq(serviceConnections.version, version))).returning()
      : await tx.insert(serviceConnections).values({ ...values, organizationId: actor.organizationId, service }).onConflictDoNothing().returning();
    if (!saved) throw fail("VERSION_CONFLICT");
    await also?.(tx, now);
    await audit(tx, { actor, requestId }, { action: "service_connection.saved", targetType: "service_connection", targetId: service,
      before: current.source === "settings" ? current.config : null, after: result.config });
  });
  await refreshConnections(app, true);
  return view(app, service, await rowOf(app.db, actor, service));
}

export async function saveGithub(app: App, actor: Actor, input: z.infer<typeof githubInput>, requestId: string) {
  const before = await rowOf(app.db, actor, "github");
  const old = before?.secretSealed ? (before.config as Config) : null;
  const same = old?.appId === input.appId;
  let privateKey = input.privateKey?.replace(/\\n/g, "\n");
  if (privateKey) {
    try {
      const key = createPrivateKey(privateKey);
      if (key.asymmetricKeyType !== "rsa") throw Error("RSA");
      privateKey = key.export({ type: "pkcs8", format: "pem" }).toString();
    } catch {
      throw invalid("privateKey", "INVALID_FORMAT");
    }
  }
  // 웹훅을 쓰지 않으면 아무도 모르는 값을 둔다. 서명이 맞지 않아 웹훅은 모두 거절된다.
  const webhookSecret = input.webhookSecret ?? (same ? undefined : randomToken(32));
  const config: Config = { appId: input.appId, clientId: input.clientId, webhook: !!input.webhookSecret || (same && !!old?.webhook) };
  return save(app, actor, "github", input.expectedVersion, config, { privateKey, clientSecret: input.clientSecret, webhookSecret }, (o) => o.appId === input.appId, requestId,
    // 토큰에서 App으로 바꾸면 App을 설치할 때까지 저장소를 쓸 수 없다. 설치하면 연결이 이어진다.
    async () => (tx, now) => dropTokenAccount(tx, actor.organizationId, now));
}

/** 개인 토큰으로 연결한다(코드·상태 정의서 22.5). 설치 단계가 없어 저장할 때 저장소 목록까지 읽는다. */
export const saveGithubToken = (app: App, actor: Actor, input: z.infer<typeof githubTokenInput>, requestId: string) =>
  save(app, actor, "github", input.expectedVersion, { mode: "token" }, { token: input.token }, () => false, requestId, async (config) => {
    const account = { installationId: -config.userId!, accountLogin: config.login!, accountType: "User" as const };
    const repos = await createGitHub(app.env, fetch, personalToken(config, { token: input.token }))!.listRepositories(account.installationId).catch((error: unknown) => {
      logError("[services] GitHub 저장소 조회 실패", error);
      throw fail(refused(error) ? "SERVICE_REJECTED" : "SERVICE_UNREACHABLE");
    });
    return (tx, now) => connectAccount(tx, actor, account, repos, now, requestId);
  });

export const saveJira = (app: App, actor: Actor, input: z.infer<typeof jiraInput>, requestId: string) =>
  save(app, actor, "jira", input.expectedVersion, { site: input.site, email: input.email }, { token: input.token }, (o) => o.site === input.site && o.email === input.email, requestId);

export const saveAnthropic = (app: App, actor: Actor, input: z.infer<typeof anthropicInput>, requestId: string) =>
  save(app, actor, "anthropic", input.expectedVersion, { model: input.model }, { apiKey: input.apiKey }, () => true, requestId);

export async function checkService(app: App, actor: Actor, service: ServiceName): Promise<ServiceView> {
  const row = await rowOf(app.db, actor, service);
  const now = app.now();
  const current = view(app, service, row);
  if (!current.source) throw fail("SERVICE_NOT_CONNECTED");
  if (current.checkError === "unreadable") return current;
  if (current.source === "env") {
    const env = app.env;
    const secrets = { privateKey: env.GITHUB_APP_PRIVATE_KEY ?? "", clientSecret: env.GITHUB_CLIENT_SECRET ?? "", webhookSecret: env.GITHUB_WEBHOOK_SECRET ?? "", token: env.JIRA_TOKEN ?? "", apiKey: env.ANTHROPIC_API_KEY ?? "" };
    const result = await verify(app, service, current.config, secrets);
    return { ...current, config: result.error ? current.config : result.config, checkedAt: now.toISOString(), checkError: result.error };
  }
  const result = await verify(app, service, current.config, openSecrets(app, row!)!);
  // 확인하는 동안 값이 바뀌었으면 옛 결과를 적지 않는다.
  await app.db.update(serviceConnections).set({ checkedAt: now, checkError: result.error, ...(result.error ? {} : { config: result.config }) })
    .where(and(eq(serviceConnections.id, row!.id), eq(serviceConnections.version, row!.version)));
  return view(app, service, await rowOf(app.db, actor, service));
}

export async function disconnectService(app: App, actor: Actor, service: ServiceName, version: number, requestId: string) {
  await app.db.transaction(async (tx) => {
    const row = await rowOf(tx, actor, service, true);
    if (!row?.secretSealed) throw fail("SERVICE_NOT_CONNECTED");
    if (row.version !== version) throw fail("VERSION_CONFLICT");
    if (service === "github") {
      await assertAppFree(tx, actor, (row.config as Config).appId, fromEnv(app, "github")?.appId);
      await dropTokenAccount(tx, actor.organizationId, app.now());
    }
    await tx.update(serviceConnections).set({ secretSealed: null, config: {}, checkedAt: null, checkError: null, version: row.version + 1, updatedBy: actor.userId, updatedAt: app.now() })
      .where(eq(serviceConnections.id, row.id));
    await audit(tx, { actor, requestId }, { action: "service_connection.disconnected", targetType: "service_connection", targetId: service, before: row.config });
  });
  await refreshConnections(app, true);
  return view(app, service, await rowOf(app.db, actor, service));
}

// ── 프로젝트별 Jira 키 ──────────────────────────────────────────

const envKeys = z.record(z.string(), z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).min(1));
/** 이 프로젝트에서 쓸 Jira 키. 운영 설정 값이 먼저고, 없으면 환경 값을 본다. */
export function jiraKeysOf(app: App, project: { publicId: string; jiraKeys: string[] }): Pick<JiraProjectView, "keys" | "source"> {
  if (project.jiraKeys.length) return { keys: project.jiraKeys, source: "settings" };
  try {
    const keys = envKeys.parse(JSON.parse(app.env.MCP_JIRA_PROJECTS ?? "{}"))[project.publicId];
    if (keys) return { keys, source: "env" };
  } catch {
    // 형식이 틀린 환경 값은 없는 것으로 본다.
  }
  return { keys: [], source: null };
}
/** 지금 쓰는 Jira 클라이언트. 연결하지 않았으면 던진다. */
export const jiraOf = (app: App) => jiraClient(app.jira ?? app.env);

export async function listJiraProjects(app: App, actor: Actor) {
  if (!view(app, "jira", await rowOf(app.db, actor, "jira")).source) throw fail("SERVICE_NOT_CONNECTED");
  try {
    return { items: await jiraOf(app).projects() };
  } catch (error) {
    logError("[services] Jira 프로젝트 조회 실패", error);
    throw fail(error instanceof JiraError && error.status < 500 && error.status !== 429 ? "SERVICE_REJECTED" : "SERVICE_UNREACHABLE");
  }
}

export async function setJiraKeys(app: App, actor: Actor, projectId: string, input: z.infer<typeof jiraKeysInput>, requestId: string): Promise<JiraProjectView> {
  if (!z.uuid().safeParse(projectId).success) throw fail("RESOURCE_NOT_FOUND");
  return app.db.transaction(async (tx) => {
    const [row] = await tx.select().from(projects).where(and(eq(projects.publicId, projectId), eq(projects.organizationId, actor.organizationId))).for("update");
    if (!row) throw fail("RESOURCE_NOT_FOUND");
    if (JSON.stringify(jiraKeysOf(app, row).keys) !== JSON.stringify(input.expectedKeys)) throw fail("VERSION_CONFLICT");
    const keys = [...new Set(input.keys)];
    await tx.update(projects).set({ jiraKeys: keys }).where(eq(projects.id, row.id));
    await audit(tx, { actor, requestId }, { action: "project.jira_keys_set", targetType: "project", targetId: row.publicId, before: row.jiraKeys, after: keys });
    return { id: row.publicId, name: row.name, ...jiraKeysOf(app, { publicId: row.publicId, jiraKeys: keys }) };
  });
}

export async function servicesView(app: App, actor: Actor): Promise<ServicesView> {
  const rows = await app.db.select().from(serviceConnections).where(eq(serviceConnections.organizationId, actor.organizationId));
  const base = new URL(app.env.APP_URL);
  const local = base.hostname === "localhost" || base.hostname.endsWith(".local") || /^[\d.]+$/.test(base.hostname) || base.hostname.startsWith("[");
  return {
    services: SERVICES.map((service) => view(app, service, rows.find((row) => row.service === service))),
    github: {
      callbackUrl: new URL("/api/v1/integrations/github/setup", base).toString(),
      webhookUrl: new URL("/api/v1/webhooks/github", base).toString(),
      webhookReachable: base.protocol === "https:" && !local,
    },
    agents: await listAgentTools(app, actor),
  };
}
