import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as createInvitation } from "@/app/api/v1/admin/invitations/route";
import { POST as revokeInvitation } from "@/app/api/v1/admin/invitations/[id]/revoke/route";
import { POST as lookupInvitation } from "@/app/api/v1/auth/invitations/lookup/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { mailDeliveries, uploads } from "@/server/db/schema";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { cleanupUploads, deliverMail, type MailMessage } from "@/server/services/mail";
import { startWorker } from "@/worker/runtime";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET, TEST_URL } from "../helpers/db";

const t = createTestApp();
const admin = client();
const PASSWORD = "correct horse battery 9";
let organizationId = 0;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "시험 조직");
  organizationId = org.id;
  await createHumanUser(t.db, { organizationId: org.id, email: "admin@ops.test", name: "관리자", password: PASSWORD, role: "admin" });
  await admin.call(login, "POST", "/api/v1/auth/login", { body: { email: "admin@ops.test", password: PASSWORD } });
});
afterAll(t.close);

const invite = (email: string) => admin.call(createInvitation, "POST", "/i", { body: { email, role: "member" } });
const statusOf = async (id: string) => (await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.publicId, id)))[0];
const latest = async (email: string) => (await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.toEmail, email)))[0];

describe("메일 발송", () => {
  it("워커가 큐의 초대 메일을 보내고, 메일의 링크로 초대를 열 수 있다", async () => {
    const sent: MailMessage[] = [];
    expect((await invite("new@ops.test")).status).toBe(201);
    // 앞선 시험 파일이 남긴 메일 작업(지운 발송 기록을 가리킨다)을 비워 이 초대 메일만 기다린다.
    const current = await latest("new@ops.test");
    await t.db.execute(sql`delete from pgboss.job where name = 'mail.send' and data->>'deliveryId' <> ${current.publicId}`);
    const worker = await startWorker({
      connectionString: TEST_URL,
      buildId: "test",
      workerId: "mail-test",
      mail: { secret: TEST_SECRET, appUrl: APP_URL, send: async (message) => void sent.push(message) },
    });
    try {
      for (let i = 0; i < 100 && sent.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      await worker.stop();
    }
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("new@ops.test");
    const token = sent[0].text.match(/\/invite#token=(\S+)/)?.[1];
    expect(token).toBeTruthy();
    const opened = await client().call(lookupInvitation, "POST", "/l", { body: { token } });
    expect(opened.body).toMatchObject({ email: "new@ops.test", role: "member", organizationName: "시험 조직" });
    const delivery = await latest("new@ops.test");
    expect(delivery).toMatchObject({ status: "sent", attempts: 1 });
    // 발송 기록에는 링크나 토큰이 없다.
    expect(JSON.stringify(delivery)).not.toContain(token!);
  });

  it("발송이 실패하면 횟수와 오류를 남기고, 마지막 시도 뒤에는 failed 다", async () => {
    await invite("fail@ops.test");
    const delivery = await latest("fail@ops.test");
    const deps = { db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async () => Promise.reject(new Error("smtp down https://secret.example/x")) };
    await expect(deliverMail(deps, delivery.publicId, 0)).rejects.toThrow();
    expect(await statusOf(delivery.publicId)).toMatchObject({ status: "queued", attempts: 1, lastError: "Error: smtp down [주소]" });
    await expect(deliverMail(deps, delivery.publicId, 5)).rejects.toThrow();
    expect(await statusOf(delivery.publicId)).toMatchObject({ status: "failed", attempts: 2 });
  });

  it("취소한 초대의 메일은 보내지 않는다", async () => {
    const created = await invite("gone@ops.test");
    await admin.call(revokeInvitation, "POST", "/r", { params: { id: created.body.id } });
    const delivery = await latest("gone@ops.test");
    const sent: MailMessage[] = [];
    expect(await deliverMail({ db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async (m) => void sent.push(m) }, delivery.publicId)).toBe("skipped");
    expect(sent).toHaveLength(0);
  });
});

describe("정리 작업", () => {
  it("기한이 지난 임시 업로드를 지운다", async () => {
    const [row] = await t.db
      .insert(uploads)
      .values({ organizationId, uploaderUserId: 1, fileName: "a.png", contentType: "image/png", sizeBytes: 3, storageKey: "uploads/1/old", expiresAt: new Date(Date.now() - 1000) })
      .returning();
    t.files.set("uploads/1/old", new Uint8Array([1, 2, 3]));
    expect(await cleanupUploads(t.db, t.app.storage)).toBe(1);
    expect(t.files.has("uploads/1/old")).toBe(false);
    expect((await t.db.select().from(uploads).where(eq(uploads.id, row.id)))[0].status).toBe("expired");
  });
});
