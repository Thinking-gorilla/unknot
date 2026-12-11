import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as docsPage } from "@/app/api/v1/docs/route";
import { GET as openapi } from "@/app/api/v1/openapi.json/route";
import { apiTokens, customers, uploads } from "@/server/db/schema";
import { buildOpenApi, errorResponse, OPERATIONS } from "@/server/openapi/registry";
import { randomToken, sha256 } from "@/server/security/keys";
import { createOrganization, createServiceUser } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { resetDb } from "../helpers/db";

type Handler = ((req: Request, segment?: { params: Promise<Record<string, string>> }) => Promise<Response>) & { access?: { kind: string; token?: string[] } };
const modules = import.meta.glob<Record<string, Handler>>("/src/app/api/v1/**/route.ts", { eager: true });

/** 파일 경로를 API 경로로 바꾼다. [ticketId] → {ticketId} */
const pathOf = (file: string) => file.replace("/src/app/api/v1", "").replace(/\/route\.ts$/, "").replace(/\[(\w+)\]/g, "{$1}");
const handlerOf = (method: string, path: string) => {
  const entry = Object.entries(modules).find(([file]) => pathOf(file) === path);
  return entry?.[1][method.toUpperCase()];
};

const t = createTestApp();
let api: ReturnType<typeof client>;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  const [customer] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  const user = await createServiceUser(t.db, { organizationId: org.id, name: "연동", role: "customer_admin", customerId: customer.id });
  const token = `unk_${randomToken(32)}`;
  await t.db.insert(apiTokens).values({
    organizationId: org.id,
    userId: user.id,
    name: "문서 시험",
    tokenPrefix: token.slice(0, 12),
    tokenHash: sha256(token),
    scopes: ["tickets:read", "tickets:write"],
    expiresAt: new Date(Date.now() + 3600_000),
    createdBy: user.id,
  });
  api = client({ token });
});
afterAll(t.close);

describe("외부용 계약 문서", () => {
  it("「토큰 허용」으로 선언한 경로와 문서의 경로가 정확히 같다", () => {
    const declared: string[] = [];
    for (const [file, exported] of Object.entries(modules)) {
      for (const [method, handler] of Object.entries(exported)) {
        if (handler?.access?.token) declared.push(`${method} ${pathOf(file)}`);
      }
    }
    const documented = OPERATIONS.map((op) => `${op.method.toUpperCase()} ${op.path}`);
    expect(declared.sort()).toEqual([...documented].sort());
    // 문서의 허용 범위도 경로의 선언과 같다.
    for (const op of OPERATIONS) expect(handlerOf(op.method, op.path)!.access!.token).toEqual(op.scopes);
  });

  it("OpenAPI 3.1 문서를 로그인 없이 주고, 인증·관리·공개 경로와 MCP 는 싣지 않는다", async () => {
    const response = openapi();
    expect(response.status).toBe(200);
    const doc = (await response.json()) as ReturnType<typeof buildOpenApi>;
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.components.securitySchemes.bearer).toMatchObject({ type: "http", scheme: "bearer" });
    expect(Object.keys(doc.paths).sort()).toEqual([...new Set(OPERATIONS.map((op) => op.path))].sort());
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/attachments/{attachmentId}", "/ticket-options", "/tickets", "/tickets/{ticketId}", "/uploads"]));
    expect(JSON.stringify(doc)).not.toMatch(/\/auth\/|\/admin\/|\/public\/|\/mcp/);
    const create = doc.paths["/tickets"].post as { parameters: { name: string; required: boolean }[]; requestBody: { content: { "application/json": { schema: { additionalProperties: boolean; required: string[] } } } } };
    expect(create.parameters.find((p) => p.name === "Idempotency-Key")?.required).toBe(true);
    expect(create.requestBody.content["application/json"].schema).toMatchObject({ additionalProperties: false, required: ["type", "title", "body"] });
  });

  it("문서 화면은 같은 출처의 자산만 쓰고 시험 호출 경고를 보여 준다", async () => {
    const response = docsPage();
    const html = await response.text();
    expect(html).toContain("실제 데이터를 바꿉니다");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/);
    expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
  });

  it("문서의 모든 경로를 실제로 불렀을 때 응답이 문서의 스키마와 맞는다", async () => {
    const seen: string[] = [];
    const call = async (operationId: string, init: Parameters<typeof api.call>[3] = {}, query = "") => {
      const op = OPERATIONS.find((o) => o.operationId === operationId)!;
      const reply = await api.call(handlerOf(op.method, op.path)!, op.method.toUpperCase(), `/api/v1${op.path}${query}`, { origin: null, ...init });
      const documented = op.responses[reply.status];
      expect(documented, `${operationId} 가 문서에 없는 상태 ${reply.status} 를 냈다`).toBeTruthy();
      if (documented.schema) {
        const parsed = documented.schema.safeParse(reply.body);
        expect(parsed.error?.issues ?? [], `${operationId} 응답이 문서와 다르다`).toEqual([]);
      }
      seen.push(operationId);
      return reply;
    };

    const upload = await call("createUpload", { body: OPERATIONS[0].request!.example });
    const [row] = await t.db.select().from(uploads).where(eq(uploads.publicId, upload.body.uploadId));
    await t.db.update(uploads).set({ sizeBytes: PNG.length }).where(eq(uploads.id, row.id));
    t.files.set(row.storageKey, PNG);
    const example = OPERATIONS.find((o) => o.operationId === "createTicket")!.request!.example as object;
    const body = { ...example, attachments: [{ uploadId: upload.body.uploadId }] };
    const created = await call("createTicket", { body, headers: { "idempotency-key": "doc-test-key-1" } });
    expect(created.status).toBe(201);
    expect((await call("createTicket", { body, headers: { "idempotency-key": "doc-test-key-1" } })).status).toBe(200);
    const list = await call("listTickets", {}, "?scope=company");
    expect(list.body.items).toHaveLength(1);
    await call("getTicket", { params: { ticketId: created.body.id } });
    await call("downloadAttachment", { params: { attachmentId: created.body.attachments[0].id } });
    await call("getTicketOptions");
    // M2 경로는 직원 토큰으로 m2-openapi 시험이 부른다.
    expect([...new Set(seen)].sort()).toEqual(OPERATIONS.filter((op) => !op.since).map((op) => op.operationId).sort());

    // 오류 응답도 문서의 모양이다.
    const missing = await api.call(handlerOf("get", "/tickets/{ticketId}")!, "GET", "/x", { params: { ticketId: "5f0c7f4e-0000-4000-8000-000000000000" } });
    expect(missing.status).toBe(404);
    expect(errorResponse.safeParse(missing.body).error?.issues ?? []).toEqual([]);
  });
});
