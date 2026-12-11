import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALLS } from "../../packages/cli/src/api";
import { run } from "../../packages/cli/src/commands";
import { apiTokens, customers } from "@/server/db/schema";
import { buildOpenApi } from "@/server/openapi/registry";
import { randomToken, sha256 } from "@/server/security/keys";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";

type Handler = (req: Request, segment?: { params: Promise<Record<string, string>> }) => Promise<Response>;
const modules = import.meta.glob<Record<string, Handler>>("/src/app/api/v1/**/route.ts", { eager: true });
const routes = Object.entries(modules).map(([file, handlers]) => {
  const path = file.replace("/src/app/api/v1", "").replace(/\/route\.ts$/, "");
  const names: string[] = [];
  const pattern = new RegExp(`^${path.replace(/\[(\w+)\]/g, (_, name: string) => (names.push(name), "([^/]+)"))}$`);
  return { pattern, names, handlers };
});

const t = createTestApp();
const tokens: Record<string, string> = {};

/** CLI 의 fetch 를 라우트 핸들러로 잇는다. 저장소 서명 주소로의 PUT·GET 은 메모리 저장소가 받는다. */
const fetchRoutes = async (input: string, init: RequestInit = {}) => {
  const url = new URL(input);
  if (url.host === "storage.test") {
    const key = url.pathname.slice(1);
    if (init.method === "PUT") {
      t.files.set(key, new Uint8Array(init.body as Buffer));
      return new Response(null, { status: 200 });
    }
    return new Response(t.files.get(key) as BodyInit);
  }
  const path = url.pathname.replace("/api/v1", "");
  for (const route of routes) {
    const match = path.match(route.pattern);
    const handler = match && route.handlers[init.method ?? "GET"];
    if (handler) {
      const params = Object.fromEntries(route.names.map((name, i) => [name, decodeURIComponent(match[i + 1])]));
      return handler(new Request(input, init), { params: Promise.resolve(params) });
    }
  }
  return new Response(JSON.stringify({ error: { code: "RESOURCE_NOT_FOUND" } }), { status: 404 });
};

async function cli(args: string[], answer = "") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, { out: (s) => out.push(s), err: (s) => err.push(s), prompt: async () => answer, fetch: fetchRoutes });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => {
  await resetDb(t.db);
  process.env.UNKNOT_CONFIG_DIR = mkdtempSync(join(tmpdir(), "unknot-cli-"));
  process.env.UNKNOT_KEYCHAIN = "off";
  delete process.env.UNKNOT_TOKEN;
  delete process.env.UNKNOT_SERVER;
  const org = await createOrganization(t.db, "시험 조직");
  const [customer] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const agent = await createHumanUser(t.db, { organizationId: org.id, email: "agent@cli.test", name: "김담당", password: "correct horse battery 9", role: "agent", allCustomers: true });
  const cust = await createHumanUser(t.db, { organizationId: org.id, email: "cust@cli.test", name: "고객", password: "correct horse battery 9", role: "customer", customerId: customer.id });
  for (const [name, user, scopes] of [
    ["agent", agent, ["tickets:read", "tickets:write", "notes:write", "projects:read", "projects:write"]],
    ["customer", cust, ["tickets:read", "tickets:write"]],
  ] as const) {
    const value = `unk_${randomToken(32)}`;
    await t.db.insert(apiTokens).values({ organizationId: org.id, userId: user.id, name: `cli-${name}`, tokenPrefix: value.slice(0, 12), tokenHash: sha256(value), scopes: [...scopes], expiresAt: new Date(Date.now() + 86_400_000), createdBy: user.id });
    tokens[name] = value;
  }
});
afterAll(t.close);

describe("CLI unknot", () => {
  it("CLI 가 부르는 경로와 메서드는 모두 외부용 계약 문서에 있다", () => {
    const doc = buildOpenApi({ version: "test", serverUrl: `${APP_URL}/api/v1` });
    for (const [method, path] of CALLS) expect(doc.paths[path]?.[method.toLowerCase()], `${method} ${path}`).toBeTruthy();
  });

  it("login 은 토큰을 확인해 권한 600 파일에 저장하고, 출력 어디에도 토큰을 넣지 않는다", async () => {
    const bad = await cli(["login", "--server", APP_URL], "unk_wrong");
    expect(bad.code).toBe(2);
    const ok = await cli(["login", "--server", APP_URL], tokens.customer);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("고객(customer)로 로그인했습니다");
    expect(ok.err).toContain("권한 600");
    const file = join(process.env.UNKNOT_CONFIG_DIR!, "credentials.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(`${ok.out}${ok.err}`).not.toContain(tokens.customer);
    const me = await cli(["whoami", "--json"]);
    expect(JSON.parse(me.out).account.name).toBe("고객");
  });

  it("고객 계정으로 첨부와 함께 접수하고, 담당자 계정으로 메모·시작·투입시간·현황을 다룬다", async () => {
    const attach = join(process.env.UNKNOT_CONFIG_DIR!, "screen.png");
    writeFileSync(attach, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]));
    const created = await cli(["tickets", "create", "--type", "bug", "--title", "저장 오류", "--body", "저장이 안 됩니다.", "--attach", attach, "--idempotency-key", "cli-create-0001"]);
    expect(created.code, created.err).toBe(0);
    expect(created.out).toContain("접수했습니다: TKT-1");
    // 첨부를 다시 올리면 새 업로드라 같은 요청이 아니다(409). 첨부 없는 접수는 같은 키로 다시 보내도 하나만 만든다.
    expect((await cli(["tickets", "create", "--type", "bug", "--title", "저장 오류", "--body", "저장이 안 됩니다.", "--attach", attach, "--idempotency-key", "cli-create-0001"])).code).toBe(1);
    const plain = ["tickets", "create", "--type", "incident", "--title", "접속 불가", "--body", "접속이 안 됩니다.", "--idempotency-key", "cli-create-0002"];
    expect((await cli(plain)).out).toContain("접수했습니다: TKT-2");
    expect((await cli(plain)).out).toContain("같은 키로 이미 접수한 티켓입니다: TKT-2");
    expect((await cli(["queue"])).code).toBe(1);

    process.env.UNKNOT_TOKEN = tokens.agent;
    try {
      const list = await cli(["tickets", "list", "--scope", "all"]);
      expect(list.out).toContain("TKT-1");
      expect((await cli(["tickets", "note", "TKT-1", "원인", "확인", "중"])).code).toBe(0);
      expect((await cli(["tickets", "draft", "TKT-1", "--body", "확인 중입니다."])).out).toContain("초안");
      const started = await cli(["tickets", "start", "1"]);
      expect(started.code, started.err).toBe(0);
      expect(started.out).toContain("처리 중");
      const updated = await cli(["tickets", "update", "TKT-1", "--urgency", "high", "--impact", "high"]);
      expect(updated.out).toContain("우선순위: p1");
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
      expect((await cli(["tickets", "log-time", "TKT-1", "--minutes", "20", "--date", today, "--note", "분석"])).out).toContain("20분");
      expect((await cli(["tickets", "wait", "TKT-1"])).code).toBe(1);
      const shown = await cli(["tickets", "show", "TKT-1", "--json"]);
      const detail = JSON.parse(shown.out);
      expect(detail.times.timeSpentMinutes).toBe(20);
      const attachmentId = detail.attachments[0].id;
      const target = join(process.env.UNKNOT_CONFIG_DIR!, "down.png");
      expect((await cli(["attachments", "download", attachmentId, "-o", target])).code).toBe(0);
      expect(readFileSync(target)[0]).toBe(0x89);
      expect((await cli(["queue"])).out).toContain("미처리");
      expect((await cli(["projects", "list"])).code).toBe(0);
      expect((await cli(["tickets", "show", "TKT-999"])).code).toBe(1);
    } finally {
      delete process.env.UNKNOT_TOKEN;
    }
  });

  it("logout 은 저장한 토큰만 지우고, 그 뒤에는 인증 실패(2)로 끝난다", async () => {
    expect((await cli(["logout"])).out).toContain("서버의 토큰은 폐기하지 않았습니다");
    expect((await cli(["whoami"])).code).toBe(2);
  });
});
