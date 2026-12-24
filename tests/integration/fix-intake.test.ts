import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PUT as putWidget } from "@/app/api/v1/admin/projects/[id]/widget/route";
import { POST as createForm } from "@/app/api/v1/admin/request-forms/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { POST as submitForm } from "@/app/api/v1/public/forms/[slug]/submissions/route";
import { POST as publicUpload } from "@/app/api/v1/public/forms/[slug]/uploads/route";
import { POST as submitWidget } from "@/app/api/v1/public/widgets/[key]/submissions/route";
import { POST as createTicket } from "@/app/api/v1/tickets/route";
import { POST as createUpload } from "@/app/api/v1/uploads/route";
import { customers, projects, requestForms, tickets, uploads } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { cleanupUploads } from "@/server/services/mail";
import { countHit, LIMITS } from "@/server/services/rate-limit";
import { client, createTestApp } from "../helpers/app";
import { resetDb, TEST_SECRET } from "../helpers/db";

/** 접수 경로의 수정 사항: 공개 제출의 검사 순서, 첨부 확정과 되돌리기, 같은 이름 프로젝트의 동시 생성. */
const t = createTestApp();
const PASSWORD = "correct horse battery 9";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const SITE = "https://shop.intake.test";
const admin = client({ ip: "198.51.100.121" });
const cust = client({ ip: "198.51.100.122" });
let organizationId = 0;
let widgetKey = "";
let ip = 0;
let n = 0;
const key = () => `intake-key-${++n}-${Date.now()}`;
/** 발신지 한도에 걸리지 않게 방문자마다 주소를 다르게 준다. */
const visitor = () => client({ ip: `198.51.101.${++ip}` });
const attachmentFiles = () => [...t.files.keys()].filter((name) => name.startsWith("attachments/"));
const uploadRow = async (publicId: string) => (await t.db.select().from(uploads).where(eq(uploads.publicId, publicId)))[0];
const ticketCount = async () => (await t.db.select({ id: tickets.id }).from(tickets)).length;
const storageCalls = () => [vi.spyOn(t.app.storage, "head"), vi.spyOn(t.app.storage, "readStart"), vi.spyOn(t.app.storage, "copy")];

type C = ReturnType<typeof client>;
async function publicFile(c: C, slug = "intake") {
  const issued = await c.call(publicUpload, "POST", "/u", { params: { slug }, body: { fileName: "a.png", contentType: "image/png", sizeBytes: PNG.length }, origin: null });
  expect(issued.status).toBe(201);
  t.files.set((await uploadRow(issued.body.uploadId)).storageKey, PNG);
  return { uploadId: issued.body.uploadId as string, claim: issued.body.claim as string };
}
const submit = (c: C, body: object, k = key(), slug = "intake") =>
  c.call(submitForm, "POST", "/s", {
    params: { slug },
    body: { title: "문의", body: "내용입니다.", email: "visitor@intake.test", formVersion: 1, botToken: "human", ...body },
    headers: { "idempotency-key": k },
    origin: null,
  });

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "접수 시험 조직");
  organizationId = org.id;
  const [customer] = await t.db.insert(customers).values({ organizationId: org.id, name: "고객 A" }).returning();
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@intake.test", name: "관리자", password: PASSWORD, role: "admin" });
  await createHumanUser(t.db, { organizationId: org.id, email: "cust@intake.test", name: "고객", password: PASSWORD, role: "customer", customerId: customer.id });
  for (const [c, email] of [[admin, "admin@intake.test"], [cust, "cust@intake.test"]] as const) {
    expect((await c.call(login, "POST", "/api/v1/auth/login", { body: { email, password: PASSWORD } })).status).toBe(200);
  }
  let formId = "";
  for (const slug of ["intake", "intake-full"]) {
    const form = await admin.call(createForm, "POST", "/x", { body: { slug, name: slug, customerId: customer.publicId, fixedType: "service_request" } });
    expect(form.status).toBe(201);
    if (slug === "intake") formId = form.body.id;
  }
  const project = await admin.call(createProject, "POST", "/x", { body: { name: "위젯 프로젝트" } });
  const widget = await admin.call(putWidget, "PUT", "/x", { params: { id: project.body.id }, body: { expectedVersion: 0, isActive: true, allowedOrigins: [SITE], formId } });
  expect(widget.status, JSON.stringify(widget.body)).toBe(200);
  widgetKey = widget.body.publicKey;
});
afterEach(() => vi.restoreAllMocks());
afterAll(t.close);

describe("공개 제출은 봇 방지 검증과 한도를 통과한 뒤에만 저장소를 쓴다", () => {
  it("봇 방지 검증에 실패하면 파일을 확인하지도 복사하지도 않고, 올린 파일은 다시 제출할 수 있다", async () => {
    const c = visitor();
    const file = await publicFile(c);
    const calls = storageCalls();
    const before = await ticketCount();
    const denied = await submit(c, { botToken: "robot", attachments: [file] });
    expect(denied.status).toBe(422);
    expect(denied.body.error.code).toBe("BOT_CHECK_FAILED");
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect(await ticketCount()).toBe(before);
    expect((await submit(c, { attachments: [file] })).status).toBe(201);
    expect(calls[2]).toHaveBeenCalledTimes(1);
  });

  it("양식 한도를 다 썼으면 저장소를 건드리지 않고 429 를 준다. 막힌 제출은 세지 않는다", async () => {
    const c = visitor();
    const file = await publicFile(c, "intake-full");
    const [form] = await t.db.select().from(requestForms).where(eq(requestForms.slug, "intake-full"));
    for (let i = 0; i < LIMITS.public_form.limit; i++) await countHit(t.db, TEST_SECRET, "public_form", String(form.id), t.app.now());
    const calls = storageCalls();
    const limited = await submit(c, { attachments: [file] }, key(), "intake-full");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: "RATE_LIMITED", retryAt: expect.any(String) });
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    const { rows } = await t.db.execute<{ top: number }>(sql`select max(count)::int as top from rate_limit_buckets where scope = 'public_form'`);
    expect(rows[0].top).toBe(LIMITS.public_form.limit);
  });

  it("봇 방지 확인과 파일 복사를 기다리는 동안 DB 연결을 붙들지 않는다", async () => {
    const c = visitor();
    const file = await publicFile(c);
    const busy: number[] = [];
    const inUse = () => void busy.push(t.app.pool.totalCount - t.app.pool.idleCount);
    vi.spyOn(t.app.botCheck, "verify").mockImplementation(async () => (inUse(), true));
    const copy = t.app.storage.copy;
    vi.spyOn(t.app.storage, "copy").mockImplementation(async (from, to) => (inUse(), copy(from, to)));
    expect((await submit(c, { attachments: [file] })).status).toBe(201);
    const widget = await c.call(submitWidget, "POST", "/w", {
      params: { key: widgetKey },
      body: { type: "service_request", title: "위젯 문의", body: "내용", botToken: "human" },
      headers: { "idempotency-key": key() },
      origin: SITE,
    });
    expect(widget.status, JSON.stringify(widget.body)).toBe(201);
    expect(busy).toEqual([0, 0, 0]);
  });

  it("같은 제출이 동시에 두 번 와도 한 번만 쓸 수 있는 봇 방지 값으로 둘 다 같은 접수 결과를 받는다", async () => {
    const c = visitor();
    const file = await publicFile(c);
    // 실제 제공자처럼 토큰은 한 번만 통과하고, 같은 시도(attempt)의 재확인만 다시 통과한다.
    const used = new Map<string, string | undefined>();
    vi.spyOn(t.app.botCheck, "verify").mockImplementation(async (token, { attempt }) => {
      expect(attempt).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
      if (used.has(token)) return used.get(token) === attempt;
      used.set(token, attempt);
      return true;
    });
    const before = { tickets: await ticketCount(), files: attachmentFiles().length };
    const k = key();
    const replies = await Promise.all([submit(c, { botToken: "once", attachments: [file] }, k), submit(c, { botToken: "once", attachments: [file] }, k)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 201]);
    expect(replies[0].body).toEqual(replies[1].body);
    expect(await ticketCount()).toBe(before.tickets + 1);
    // 진 쪽이 복사해 둔 파일은 남지 않는다.
    expect(attachmentFiles()).toHaveLength(before.files + 1);
    // 다른 제출이 같은 값을 다시 쓰면 거절한다.
    expect((await submit(c, { botToken: "once" })).body.error.code).toBe("BOT_CHECK_FAILED");
  });
});

describe("첨부 확정", () => {
  const upload = async () => {
    const issued = await cust.call(createUpload, "POST", "/x", { body: { fileName: "화면.png", contentType: "image/png", sizeBytes: PNG.length } });
    expect(issued.status).toBe(201);
    const row = await uploadRow(issued.body.uploadId);
    t.files.set(row.storageKey, PNG);
    return { id: row.publicId, storageKey: row.storageKey };
  };
  const send = (uploadId: string, k = key()) =>
    cust.call(createTicket, "POST", "/x", {
      body: { type: "incident", title: "화면이 깨집니다", body: "첨부를 봐 주세요.", attachments: [{ uploadId }] },
      headers: { "idempotency-key": k },
    });

  it("파일을 확인한 뒤 저장이 되돌려지면 복사본만 지우고 임시 파일은 남겨, 같은 요청을 다시 보내면 접수된다", async () => {
    const file = await upload();
    const before = { tickets: await ticketCount(), files: attachmentFiles() };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const copy = vi.spyOn(t.app.storage, "copy");
    const transaction = t.db.transaction.bind(t.db);
    vi.spyOn(t.app.db, "transaction").mockImplementationOnce((run, config) =>
      transaction(async (tx) => {
        await run(tx);
        throw new Error("커밋 직전에 연결이 끊겼습니다");
      }, config),
    );
    const k = key();
    expect((await send(file.id, k)).status).toBe(500);
    expect(logged).toHaveBeenCalled();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(await ticketCount()).toBe(before.tickets);
    expect(attachmentFiles()).toEqual(before.files);
    expect(t.files.has(file.storageKey)).toBe(true);
    expect((await uploadRow(file.id)).status).toBe("pending");

    const retried = await send(file.id, k);
    expect(retried.status).toBe(201);
    expect(retried.body.attachments).toHaveLength(1);
    expect(attachmentFiles()).toHaveLength(before.files.length + 1);
    expect(t.files.has(file.storageKey)).toBe(false);
  });

  it("확인과 복사 사이에 내용이 바뀌면 UPLOAD_NOT_READY 이고 티켓도 복사본도 남지 않는다", async () => {
    const file = await upload();
    const before = { tickets: await ticketCount(), files: attachmentFiles() };
    const copy = t.app.storage.copy;
    const swapped = vi.spyOn(t.app.storage, "copy").mockImplementationOnce(async (from, to) => {
      // 크기는 같고 내용만 다른 파일로 바꿔 올린다.
      t.files.set(from, new Uint8Array(PNG.length).fill(0x4d));
      return copy(from, to);
    });
    const refused = await send(file.id);
    expect(swapped).toHaveBeenCalledTimes(1);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe("UPLOAD_NOT_READY");
    expect(await ticketCount()).toBe(before.tickets);
    expect(attachmentFiles()).toEqual(before.files);
  });

  it("기한이 지난 업로드의 파일을 지우지 못하면 대기로 남겨 기록하고, 다음 정리 때 다시 지운다", async () => {
    const [kept, removed] = [await upload(), await upload()];
    const now = t.app.now();
    await t.db.update(uploads).set({ expiresAt: new Date(now.getTime() - 60_000) }).where(inArray(uploads.publicId, [kept.id, removed.id]));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const remove = t.app.storage.remove;
    const failing = vi.spyOn(t.app.storage, "remove").mockImplementation(async (name) => {
      if (name === kept.storageKey) throw new Error("저장소 응답 없음");
      return remove(name);
    });
    expect(await cleanupUploads(t.db, t.app.storage, now)).toBe(1);
    expect((await uploadRow(kept.id)).status).toBe("pending");
    expect((await uploadRow(removed.id)).status).toBe("expired");
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain(kept.id);

    failing.mockRestore();
    expect(await cleanupUploads(t.db, t.app.storage, now)).toBe(1);
    expect((await uploadRow(kept.id)).status).toBe("expired");
    expect(t.files.has(kept.storageKey)).toBe(false);
  });
});

describe("같은 이름의 프로젝트", () => {
  const create = (name: string) => admin.call(createProject, "POST", "/x", { body: { name } });

  it("동시에 두 번 만들면 하나는 201, 하나는 이름 중복 422 다", async () => {
    const replies = await Promise.all([create("동시 생성"), create("동시 생성")]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 422]);
    expect(replies.find((reply) => reply.status === 422)!.body.error).toMatchObject({ code: "VALIDATION_FAILED", fields: [{ field: "name", code: "DUPLICATE" }] });
  });

  it("미리 하는 조회에 보이지 않던 이름이 먼저 저장돼도 500 이 아니라 이름 중복이다", async () => {
    let pending: ReturnType<typeof create> | undefined;
    await t.db.transaction(async (tx) => {
      await tx.insert(projects).values({ organizationId, name: "먼저 저장" });
      pending = create("먼저 저장");
      // 요청이 유일 제약에서 이 트랜잭션을 기다릴 때까지 둔다.
      for (let i = 0; i < 100; i++) {
        const { rows } = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (rows[0].n > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("요청이 잠금을 기다리지 않았습니다");
    });
    const reply = await pending!;
    expect(reply.status).toBe(422);
    expect(reply.body.error.fields).toEqual([{ field: "name", code: "DUPLICATE" }]);
  });
});
