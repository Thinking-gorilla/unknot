import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as createProject } from "@/app/api/v1/projects/route";
import { createDatabase } from "@/server/db/client";
import { agentJobs, apiTokens, localAgents, mailDeliveries, notifications, projects, requestKeys, tasks, workerHeartbeats } from "@/server/db/schema";
import { createQueue } from "@/server/integrations/queue";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { cleanupLocalAgents } from "@/server/services/local-agent-cleanup";
import { cleanupRetention, deliverMail, MailBusyError, messageIdOf, type MailMessage } from "@/server/services/mail";
import { runSteps } from "@/worker/runtime";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb, TEST_SECRET, TEST_URL } from "../helpers/db";

/** 워커·큐·연결 풀의 수정 사항(감사 7·10·14·16·17번, 로컬 에이전트 정리). */
const t = createTestApp();
const admin = client({ ip: "198.51.100.71" });
const PASSWORD = "correct horse battery 9";
const DAY = 86_400_000;
let organizationId = 0;
let userId = 0;
let taskId = 0;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "워커 시험 조직");
  organizationId = org.id;
  const user = await createHumanUser(t.db, { organizationId: org.id, email: "admin@worker.test", name: "관리자", password: PASSWORD, role: "admin" });
  userId = user.id;
  expect((await admin.call(login, "POST", "/api/v1/auth/login", { body: { email: "admin@worker.test", password: PASSWORD } })).status).toBe(200);
  const project = await admin.call(createProject, "POST", "/x", { body: { name: "정리 시험" } });
  expect(project.status).toBe(201);
  const [projectRow] = await t.db.select().from(projects).where(eq(projects.publicId, project.body.id));
  const [task] = await t.db.insert(tasks).values({ projectId: projectRow.id, title: "정리 대상 작업", createdBy: user.id }).returning();
  taskId = task.id;
});
afterAll(t.close);

describe("주기 작업의 단계", () => {
  it("한 단계가 실패해도 나머지 단계는 돌고, 작업은 실패로 끝난다", async () => {
    const ran: string[] = [];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      runSteps("시험", {
        first: async () => void ran.push("first"),
        broken: async () => {
          throw new Error("고장");
        },
        last: async () => void ran.push("last"),
      }),
    ).rejects.toThrow("1개 단계 실패");
    quiet.mockRestore();
    expect(ran).toEqual(["first", "last"]);
    expect(await runSteps("시험", { a: async () => 1, b: async () => "둘" })).toEqual({ a: 1, b: "둘" });
  });
});

describe("메일 발송", () => {
  it("같은 발송을 두 작업이 동시에 잡아도 한 번만 보내고, Message-ID 는 발송 기록마다 고정이다", async () => {
    const [target] = await t.db.insert(mailDeliveries).values({ organizationId, kind: "admin_notice", toEmail: "twice@worker.test", detail: { title: "시험", message: "본문" } }).returning();
    const sent: MailMessage[] = [];
    const deps = {
      db: t.db,
      secret: TEST_SECRET,
      appUrl: APP_URL,
      send: async (message: MailMessage) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        sent.push(message);
      },
    };
    // 첫 작업이 보내는 도중에 같은 발송을 다른 작업이 집는다. 뒤의 작업은 보내지 않고 오류로 끝나 큐가 나중에 다시 부른다.
    const results = await Promise.allSettled([deliverMail(deps, target.publicId), new Promise((resolve) => setTimeout(resolve, 20)).then(() => deliverMail(deps, target.publicId))]);
    expect(results[0]).toEqual({ status: "fulfilled", value: "sent" });
    expect(results[1]).toMatchObject({ status: "rejected", reason: expect.any(MailBusyError) });
    expect(sent).toHaveLength(1);
    expect(sent[0].messageId).toBe(`<${target.publicId}@localhost>`);
    expect(messageIdOf("https://help.example.com", target.publicId)).toBe(`<${target.publicId}@help.example.com>`);
    const [after] = await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.id, target.id));
    expect(after).toMatchObject({ status: "sent", attempts: 1, claimedAt: null });
    expect(await deliverMail(deps, target.publicId)).toBe("skipped");
    expect(sent).toHaveLength(1);
  });

  it("멈춘 워커가 잡아 둔 발송은 20분 뒤에 다른 작업이 이어받고, 실패한 시도는 바로 놓는다", async () => {
    const [held] = await t.db
      .insert(mailDeliveries)
      .values({ organizationId, kind: "admin_notice", toEmail: "held@worker.test", detail: { title: "시험", message: "본문" }, attempts: 1, claimedAt: new Date(Date.now() - 19 * 60_000) })
      .returning();
    const sent: MailMessage[] = [];
    const deps = { db: t.db, secret: TEST_SECRET, appUrl: APP_URL, send: async (message: MailMessage) => void sent.push(message) };
    await expect(deliverMail(deps, held.publicId)).rejects.toBeInstanceOf(MailBusyError);
    await t.db.update(mailDeliveries).set({ claimedAt: new Date(Date.now() - 21 * 60_000) }).where(eq(mailDeliveries.id, held.id));
    const failing = { ...deps, send: async () => Promise.reject(new Error("smtp down")) };
    await expect(deliverMail(failing, held.publicId)).rejects.toThrow("smtp down");
    expect((await t.db.select().from(mailDeliveries).where(eq(mailDeliveries.id, held.id)))[0]).toMatchObject({ status: "queued", attempts: 2, claimedAt: null });
    expect(await deliverMail(deps, held.publicId)).toBe("sent");
    expect(sent).toHaveLength(1);
  });
});

describe("보존 기간 정리", () => {
  it("기간이 지난 재전송 키·생존 신호·끝난 발송 기록·읽은 알림만 지우고, 멈춘 대기 발송은 실패로 닫는다", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const key = (name: string, createdAt: Date) => ({ userId, idempotencyKey: `retention-${name}`, requestHash: "h".repeat(64), taskId, createdAt });
    await t.db.insert(requestKeys).values([key("old", ago(31)), key("new", ago(29))]);
    await t.db.insert(workerHeartbeats).values([
      { workerId: "gone:1", buildId: "b", lastSeenAt: ago(8) },
      { workerId: "alive:1", buildId: "b", lastSeenAt: ago(1) },
    ]);
    const mail = (toEmail: string, status: "queued" | "sent" | "failed", createdAt: Date) => ({
      organizationId,
      kind: "admin_notice" as const,
      toEmail,
      detail: { title: "보존" },
      status,
      createdAt,
      sentAt: status === "sent" ? createdAt : null,
    });
    await t.db.insert(mailDeliveries).values([
      mail("old-sent@r.test", "sent", ago(181)),
      mail("old-failed@r.test", "failed", ago(181)),
      mail("recent-sent@r.test", "sent", ago(10)),
      mail("stuck@r.test", "queued", ago(2)),
      mail("fresh@r.test", "queued", ago(0)),
    ]);
    const notice = (title: string, createdAt: Date, readAt: Date | null) => ({ organizationId, userId, kind: "ticket_assigned" as const, detail: { title }, createdAt, readAt });
    await t.db.insert(notifications).values([notice("읽은 옛 알림", ago(181), ago(180)), notice("안 읽은 옛 알림", ago(181), null), notice("읽은 새 알림", ago(5), ago(4))]);

    await cleanupRetention(t.db, now);

    expect((await t.db.select().from(requestKeys)).map((row) => row.idempotencyKey)).toEqual(["retention-new"]);
    expect((await t.db.select().from(workerHeartbeats)).map((row) => row.workerId)).toEqual(["alive:1"]);
    const mails = await t.db.select().from(mailDeliveries).where(sql`${mailDeliveries.toEmail} like '%@r.test'`);
    expect(Object.fromEntries(mails.map((row) => [row.toEmail, row.status]))).toEqual({ "recent-sent@r.test": "sent", "stuck@r.test": "failed", "fresh@r.test": "queued" });
    expect(mails.find((row) => row.toEmail === "stuck@r.test")!.lastError).toBe("발송 작업이 끝나지 않았습니다.");
    expect((await t.db.select().from(notifications)).map((row) => row.detail.title).sort()).toEqual(["안 읽은 옛 알림", "읽은 새 알림"]);
  });
});

describe("로컬 에이전트 정리", () => {
  it("끊긴 실행을 실패로 확정하고, 보존 기간이 지난 실행 기록과 실행기 행을 지운다", async () => {
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const [token] = await t.db
      .insert(apiTokens)
      .values({ organizationId, userId, name: "agent", tokenPrefix: "unk_test_001", tokenHash: "x".repeat(64), scopes: ["projects:read", "projects:write"], expiresAt: new Date(now.getTime() + DAY), createdBy: userId })
      .returning();
    const info = { name: "PC", repo: "acme/app", path: "/work/app", verify: false, qa: false, tools: [] };
    const agent = async (seenAt: Date) => (await t.db.insert(localAgents).values({ userId, tokenId: token.id, info, seenAt }).returning())[0];
    const spec = { action: "analyze", paths: ["src/a.ts"], choices: {}, includeDiff: false } as typeof agentJobs.$inferInsert["spec"];
    const job = async (agentId: number, state: typeof agentJobs.$inferInsert["state"], updatedAt: Date, report?: typeof agentJobs.$inferInsert["report"]) =>
      (await t.db.insert(agentJobs).values({ agentId, taskId, version: 1, spec, state, updatedAt, report }).returning())[0];

    const live = await agent(now); // 지금 통신 중
    const dead = await agent(ago(20 * 60_000)); // 실행 도중 끊김
    const stale = await agent(ago(31 * DAY)); // 오래 전에 끝난 실행기
    const idle = await agent(ago(31 * DAY)); // 실행 기록이 최근에 끝난 실행기
    const running = await job(live.id, "running", ago(30_000));
    const lost = await job(dead.id, "running", ago(15 * 60_000));
    const lostWithLog = await job(stale.id, "stopping", ago(31 * DAY), { jobId: "00000000-0000-4000-8000-000000000001", log: "마지막 로그" });
    const oldDone = await job(stale.id, "success", ago(31 * DAY), { jobId: "00000000-0000-4000-8000-000000000002", log: "끝", finish: "success" });
    const recentDone = await job(idle.id, "failed", ago(5 * DAY));

    expect(await cleanupLocalAgents(t.db, now)).toEqual({ failed: 2, jobs: 1, agents: 0 });
    const state = async (id: number) => (await t.db.select().from(agentJobs).where(eq(agentJobs.id, id)))[0];
    expect((await state(running.id)).state).toBe("running");
    expect(await state(lost.id)).toMatchObject({ state: "failed", report: { jobId: lost.publicId, log: "연결이 끊겼습니다. PC의 실행 결과를 확인하세요." } });
    // 남아 있던 보고는 그대로 둔다. finish 는 채우지 않아 PC 의 실제 결과를 한 번 받을 수 있다.
    expect(await state(lostWithLog.id)).toMatchObject({ state: "failed", report: { log: "마지막 로그" } });
    expect((await state(lostWithLog.id)).report?.finish).toBeUndefined();
    expect(await state(oldDone.id)).toBeUndefined();
    expect((await state(recentDone.id)).state).toBe("failed");

    // 방금 실패로 닫은 실행은 30일 뒤에 지워지고, 그때 남은 실행 기록이 없는 실행기 행도 지워진다.
    const later = new Date(now.getTime() + 31 * DAY);
    expect(await cleanupLocalAgents(t.db, later)).toEqual({ failed: 1, jobs: 3, agents: 3 });
    expect(await t.db.select().from(agentJobs)).toHaveLength(1);
    // 그때까지 진행 중이던 실행은 끊긴 것으로 닫혔고, 그 실행기 행은 실행 기록이 남아 있어 그대로다.
    expect((await t.db.select().from(localAgents)).map((row) => row.id)).toEqual([live.id]);
  });
});

describe("연결 풀과 큐", () => {
  it("풀은 상한과 시간 제한을 갖고, 쉬던 연결의 오류로 프로세스가 죽지 않는다", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db, pool, close } = createDatabase(TEST_URL, { max: 2, statementTimeoutMs: 1500 });
    try {
      expect(pool.options.max).toBe(2);
      expect(pool.options.connectionTimeoutMillis).toBe(10_000);
      const shown = await db.execute<{ statement_timeout: string; idle: string }>(sql`select current_setting('statement_timeout') as statement_timeout, current_setting('idle_in_transaction_session_timeout') as idle`);
      expect(shown.rows[0]).toEqual({ statement_timeout: "1500ms", idle: "2min" });
      await expect(db.execute(sql`select pg_sleep(3)`)).rejects.toThrow();
      // 듣는 쪽이 없으면 emit 이 예외를 던져 프로세스가 죽는다.
      expect(() => pool.emit("error", new Error("연결이 끊겼습니다"))).not.toThrow();
      expect(quiet).toHaveBeenCalled();
    } finally {
      quiet.mockRestore();
      await close();
    }
    const unlimited = createDatabase(TEST_URL, { statementTimeoutMs: 0, idleInTransactionTimeoutMs: 0 });
    const plain = await unlimited.db.execute<{ statement_timeout: string }>(sql`select current_setting('statement_timeout') as statement_timeout`);
    expect(plain.rows[0].statement_timeout).toBe("0");
    await unlimited.close();
  });

  it("큐 시작에 한 번 실패해도 다음 요청은 다시 시작한다", async () => {
    const queue = createQueue(TEST_URL);
    const start = vi.spyOn(PgBoss.prototype, "start").mockRejectedValueOnce(new Error("DB 가 아직 뜨지 않았습니다"));
    const create = vi.spyOn(PgBoss.prototype, "createQueue");
    try {
      const send = () => t.db.transaction((tx) => queue.send(tx, "test.fix_queue", { n: 1 }));
      await expect(send()).rejects.toThrow("DB 가 아직 뜨지 않았습니다");
      await expect(send()).resolves.toBeUndefined();
      await send();
      expect(start).toHaveBeenCalledTimes(2);
      // 같은 큐는 한 번만 만든다(넣을 때마다 다시 확인하지 않는다).
      expect(create.mock.calls.filter(([name]) => name === "test.fix_queue")).toHaveLength(1);
    } finally {
      start.mockRestore();
      create.mockRestore();
      await queue.stop();
      await t.db.execute(sql`delete from pgboss.job where name = 'test.fix_queue'`);
    }
  });
});
