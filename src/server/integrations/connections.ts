import { asc, eq } from "drizzle-orm";
import type { ServiceName } from "@/lib/services";
import type { App } from "../app";
import { organizations, serviceConnections } from "../db/schema";
import type { Env } from "../env";
import { logError } from "../http/errors";
import { openSecret, sealSecret } from "../security/keys";
import { createTriageModel } from "./ai";
import { createGitHub } from "./github";

/**
 * 운영 설정에서 넣은 외부 서비스 연결(코드·상태 정의서 22장)을 실행 중인 서버에 끼운다.
 * 서비스 함수는 지금처럼 app.github·app.ai·app.jira 만 본다. 저장한 값이 없으면 시작할 때의 값(환경 파일)을 그대로 둔다.
 */
export type ServiceRow = typeof serviceConnections.$inferSelect;
export type Secrets = Record<string, string>;
export type JiraCredentials = { JIRA_URL?: string; JIRA_EMAIL?: string; JIRA_TOKEN?: string };

const PURPOSE = "unknot:service";
/** 다른 프로세스에서 바꾼 값을 알아차리기까지의 시간. */
const TTL_MS = 3000;
const SLOT = { github: "github", jira: "jira", anthropic: "ai" } as const;

export const sealSecrets = (app: App, secrets: Secrets) => sealSecret(app.env.AUTH_SECRET, PURPOSE, JSON.stringify(secrets));
export function openSecrets(app: App, row: Pick<ServiceRow, "secretSealed">): Secrets | null {
  const text = row.secretSealed ? openSecret(app.env.AUTH_SECRET, PURPOSE, row.secretSealed) : null;
  return text === null ? null : (JSON.parse(text) as Secrets);
}

/** 개인 토큰으로 저장한 GitHub 연결이면 그 값. App 연결이면 undefined. */
export const personalToken = (config: Record<string, unknown>, secrets: Secrets) =>
  config.mode === "token" ? { token: secrets.token, login: String(config.login ?? "") } : undefined;

/** 연결 값을 환경 값의 모양으로 바꾼다. 어댑터는 출처를 모른다. */
export function serviceEnv(app: App, service: ServiceName, config: Record<string, unknown>, secrets: Secrets): Env {
  const text = (key: string) => String(config[key] ?? "");
  const values =
    service === "github"
      ? { GITHUB_APP_ID: text("appId"), GITHUB_APP_SLUG: text("slug"), GITHUB_CLIENT_ID: text("clientId"),
          GITHUB_APP_PRIVATE_KEY: secrets.privateKey, GITHUB_CLIENT_SECRET: secrets.clientSecret, GITHUB_WEBHOOK_SECRET: secrets.webhookSecret }
      : service === "jira"
        ? { JIRA_URL: text("site"), JIRA_EMAIL: text("email"), JIRA_TOKEN: secrets.token }
        : { ANTHROPIC_API_KEY: secrets.apiKey, AI_TRIAGE_MODEL: text("model") };
  return { ...app.env, ...values };
}

function build(app: App, row: ServiceRow) {
  const secrets = openSecrets(app, row);
  // 열 수 없는 값은 환경 값으로 넘어가지 않고 끈다. 다른 계정으로 조용히 바뀌는 것보다 낫다.
  if (!secrets) {
    logError(`[services] ${row.service} 비밀값을 열 수 없음`, Error("AUTH_SECRET이 바뀌었는지 확인하세요."));
    return row.service === "jira" ? {} : null;
  }
  const env = serviceEnv(app, row.service, row.config, secrets);
  if (row.service === "github") return createGitHub(env, fetch, personalToken(row.config, secrets));
  if (row.service === "anthropic") return createTriageModel(env);
  return { JIRA_URL: env.JIRA_URL, JIRA_EMAIL: env.JIRA_EMAIL, JIRA_TOKEN: env.JIRA_TOKEN };
}

type State = { readAt: number; pending: Promise<void>; stamps: Partial<Record<ServiceName, string>>; base: Partial<Record<ServiceName, unknown>> };
const states = new WeakMap<App, State>();

async function read(app: App, state: State) {
  // 클라이언트는 서버에 하나라서 가장 먼저 만든 조직의 값을 쓴다(22.2).
  const first = app.db.select({ id: organizations.id }).from(organizations).orderBy(asc(organizations.id)).limit(1);
  const rows = await app.db.select().from(serviceConnections).where(eq(serviceConnections.organizationId, first));
  const slots = app as unknown as Record<string, unknown>;
  for (const service of Object.keys(SLOT) as ServiceName[]) {
    const row = rows.find((item) => item.service === service && item.secretSealed);
    const before = state.stamps[service] ?? "";
    const stamp = row ? `${row.id}:${row.version}:${row.updatedAt.getTime()}` : "";
    if (stamp === before) continue;
    if (!before) state.base[service] = slots[SLOT[service]];
    slots[SLOT[service]] = row ? build(app, row) : state.base[service];
    state.stamps[service] = stamp;
  }
}

/** 저장된 연결 값을 다시 읽는다. 최근에 읽었으면 건너뛰고, force 면 지금 읽는다. 읽지 못하면 쓰던 값을 유지한다. */
export function refreshConnections(app: App, force = false): Promise<void> {
  let state = states.get(app);
  if (!state) states.set(app, (state = { readAt: 0, pending: Promise.resolve(), stamps: {}, base: {} }));
  const current = state;
  if (force || Date.now() - current.readAt >= TTL_MS) {
    current.readAt = Date.now();
    // 차례로 읽는다. 먼저 시작한 읽기가 늦게 끝나 새 값을 덮는 일이 없다.
    current.pending = current.pending.then(() => read(app, current)).catch((error) => logError("[services] 연결 값을 읽지 못함", error));
  }
  return current.pending;
}
