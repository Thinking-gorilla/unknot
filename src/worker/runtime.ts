import { refreshConnections } from "@/server/integrations/connections";
import { PgBoss } from "pg-boss";
import { sql } from "drizzle-orm";
import { createDatabase } from "@/server/db/client";
import { workerHeartbeats } from "@/server/db/schema";
import {
  CHANNEL_QUEUE,
  CLEANUP_THROTTLES_QUEUE,
  CLEANUP_UPLOADS_QUEUE,
  GITHUB_RETRY,
  sendOptionsOf,
  type Queue,
  type SendOptions,
  TRIAGE_QUEUE,
  MAIL_INBOUND_QUEUE,
  SLA_SWEEP_QUEUE,
  TRIAGE_RETRY,
  GITHUB_TRANSFER_QUEUE,
  GITHUB_WEBHOOK_QUEUE,
  GITHUB_PROJECT_ITEM_QUEUE,
  GITHUB_TASK_ISSUE_QUEUE,
  GITHUB_ISSUE_IMPORT_QUEUE,
  MAIL_QUEUE,
  MAIL_RETRY,
  WAITING_SWEEP_QUEUE,
  executorOf,
} from "@/server/integrations/queue";
import type { GitHub } from "@/server/integrations/github";
import { createOutbound, type Outbound } from "@/server/integrations/outbound";
import { cleanupChannelDeliveries, deliverChannel } from "@/server/services/channels";
import { cleanupGitHub, markWebhookFailed, processTransfer, processWebhook, sweepStaleTransfers } from "@/server/services/github";
import type { App } from "@/server/app";
import { logError } from "@/server/http/errors";
import type { Env } from "@/server/env";
import type { Db } from "@/server/services/accounts";
import { sweepProjectAutomation } from "@/server/services/project-automation";
import { sweepResolved, sweepWaiting } from "@/server/services/ticket-ops";
import { processTriage } from "@/server/services/ai-triage";
import { processInbound } from "@/server/services/inbound-mail";
import { sweepSla } from "@/server/services/sla";
import { sweepOpsAutomation } from "@/server/services/ops-automation";
import { cleanupCheckRuns, processProjectItem } from "@/server/services/deployments";
import { processIssueImport, processTaskIssue, sweepStaleTaskIssues } from "@/server/services/task-issues";
import type { TriageModel } from "@/server/integrations/ai";
import type { Storage } from "@/server/integrations/storage";
import { cleanupLocalAgents } from "@/server/services/local-agent-cleanup";
import { cleanupExpired, cleanupRetention, cleanupUploads, deliverMail, type MailMessage } from "@/server/services/mail";

export const PING_QUEUE = "system.ping";
const OPS_AUTOMATION_QUEUE = "tickets.ops_automation";
/** `in_progress` 에서 멈춘 이관·작업 이슈를 확인 필요로 돌리는 주기 작업(코드·상태 정의서 10.1·15.6). */
export const GITHUB_STALE_QUEUE = "github.stale_sweep";
export const HEARTBEAT_INTERVAL_MS = 10_000;

export type WorkerOptions = {
  connectionString: string;
  /** 업무 함수가 읽는 환경 값(회신 토큰 비밀값, 앱 주소). 없으면 mail 설정에서 만든다. */
  env?: Pick<Env, "AUTH_SECRET" | "APP_URL">;
  buildId: string;
  workerId: string;
  heartbeatIntervalMs?: number;
  /** 메일 발송. 없으면 메일 큐를 처리하지 않는다. */
  mail?: { secret: string; appUrl: string; replyDomain?: string | null; send(message: MailMessage): Promise<void> };
  /** 임시 업로드를 지울 저장소. 없으면 표시만 바꾼다. */
  storage?: Storage | null;
  /** GitHub App 연동. 없으면 이관 작업은 설정 오류로 끝나고 웹훅은 무시한다. */
  github?: GitHub | null;
  ai?: TriageModel | null;
  /** 외부 알림 채널로 보내는 요청. 없으면 실제 요청을 보낸다. */
  outbound?: Outbound;
};

/**
 * 한 작업 안의 여러 단계를 서로 막지 않게 돌린다. 한 단계가 실패해도 나머지를 끝까지 돌리고,
 * 실패가 있었으면 마지막에 던져 큐에 실패로 남긴다(다음 주기에 다시 돈다).
 */
export async function runSteps<T extends Record<string, () => Promise<unknown>>>(job: string, steps: T) {
  const results: Record<string, unknown> = {};
  const failures: unknown[] = [];
  for (const [name, step] of Object.entries(steps)) {
    try {
      results[name] = await step();
    } catch (error) {
      logError(`[worker] ${job}: ${name} 실패`, error);
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, `${job}: ${failures.length}개 단계 실패`);
  return results as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

/**
 * 워커를 시작한다. 생존 신호, 큐가 끝까지 동작하는지 확인하는 ping 큐,
 * 메일 발송 큐, 정리 작업(임시 업로드, 수명이 끝난 집계)을 돌린다.
 */
export async function startWorker(options: WorkerOptions) {
  const { db, close } = createDatabase(options.connectionString);
  // 스키마는 마이그레이션(운영에서는 dbinit)이 만든다. 앱 계정에는 스키마를 만들 권한이 없다.
  const boss = new PgBoss({ connectionString: options.connectionString, createSchema: false });
  boss.on("error", (error) => logError("[worker] 큐 오류", error));

  const beat = () =>
    db
      .insert(workerHeartbeats)
      .values({ workerId: options.workerId, buildId: options.buildId })
      .onConflictDoUpdate({
        target: workerHeartbeats.workerId,
        set: { buildId: options.buildId, lastSeenAt: sql`now()` },
      });

  await boss.start();
  await boss.createQueue(PING_QUEUE);
  await boss.work(PING_QUEUE, async () => {
    await beat();
    return { buildId: options.buildId };
  });

  await boss.createQueue(MAIL_QUEUE);
  const mail = options.mail;
  if (mail) {
    await boss.work<{ deliveryId: string }>(MAIL_QUEUE, async ([job]) => {
      await deliverMail({ db, secret: mail.secret, appUrl: mail.appUrl, replyDomain: mail.replyDomain ?? null, send: mail.send }, job.data.deliveryId, job.retryCount);
    });
  }
  await boss.createQueue(CLEANUP_UPLOADS_QUEUE);
  await boss.createQueue(CLEANUP_THROTTLES_QUEUE);
  await boss.work(CLEANUP_UPLOADS_QUEUE, async () => void (await cleanupUploads(db, options.storage ?? null)));
  // 하루 한 번의 정리. 한 정리가 실패해도 나머지 정리는 돈다.
  await boss.work(CLEANUP_THROTTLES_QUEUE, () =>
    runSteps("정리", {
      expired: () => cleanupExpired(db),
      github: () => cleanupGitHub(db),
      channels: () => cleanupChannelDeliveries(db),
      retention: () => cleanupRetention(db),
      checkRuns: () => cleanupCheckRuns(db),
      localAgents: () => cleanupLocalAgents(db),
    }),
  );
  await boss.schedule(CLEANUP_UPLOADS_QUEUE, "7 * * * *");
  await boss.schedule(CLEANUP_THROTTLES_QUEUE, "23 3 * * *");

  // 답변 대기 무응답 처리(코드·상태 정의서 9.6). 알림 메일은 같은 트랜잭션에서 메일 큐에 넣는다.
  // 워커 업무 함수가 쓰는 최소한의 App. 큐 작업은 업무 행과 같은 트랜잭션에서 넣는다.
  const sweepApp = {
    db,
    now: () => new Date(),
    github: options.github ?? null,
    ai: options.ai ?? null,
    outbound: options.outbound ?? createOutbound(),
    env: options.env ?? { AUTH_SECRET: options.mail?.secret ?? "", APP_URL: options.mail?.appUrl ?? "" },
    queue: {
      sendMail: async (tx: Db, deliveryId: string) => void (await boss.send(MAIL_QUEUE, { deliveryId }, { ...MAIL_RETRY, db: executorOf(tx) })),
      send: async (tx: Db, queue: string, data: Record<string, unknown>, extra: SendOptions = {}) =>
        void (await boss.send(queue, data, { ...sendOptionsOf(extra), db: executorOf(tx) })),
      stop: async () => undefined,
    } satisfies Queue,
  } as unknown as App;
  // 운영 설정에서 바꾼 GitHub·AI 연결을 작업마다 다시 읽는다(코드·상태 정의서 22.2).
  const fresh = () => refreshConnections(sweepApp, true);
  await boss.createQueue(WAITING_SWEEP_QUEUE);
  // 답변 대기 정리와 해결 뒤 무응답 종료(코드·상태 정의서 18.3)를 함께 돈다.
  // 세 정리는 서로 독립이다. 하나가 실패해도 나머지는 돈다.
  await boss.work(WAITING_SWEEP_QUEUE, () =>
    runSteps("무응답 정리", {
      waiting: () => sweepWaiting(sweepApp),
      resolved: () => sweepResolved(sweepApp),
      automation: () => sweepProjectAutomation(sweepApp),
    }),
  );
  await boss.schedule(WAITING_SWEEP_QUEUE, "*/15 * * * *");

  // GitHub 이관과 웹훅(API 명세 14.4, 14.6). 일시 오류는 던져서 큐가 다시 시도하게 한다.
  await boss.createQueue(GITHUB_TRANSFER_QUEUE);
  await boss.createQueue(GITHUB_WEBHOOK_QUEUE);
  await boss.work<{ transferId: string }>(GITHUB_TRANSFER_QUEUE, async ([job]) => void (await fresh(), await processTransfer(sweepApp, job.data.transferId)));
  await boss.work<{ deliveryId: string }>(GITHUB_WEBHOOK_QUEUE, async ([job]) => {
    try {
      await fresh();
      await processWebhook(sweepApp, job.data.deliveryId);
    } catch (error) {
      if (job.retryCount >= GITHUB_RETRY.retryLimit) await markWebhookFailed(sweepApp, job.data.deliveryId);
      throw error;
    }
  });

  // AI 분류 추천(코드·상태 정의서 12.1). 일시 오류는 마지막 시도 전까지 던져서 다시 시도한다.
  await boss.createQueue(TRIAGE_QUEUE);
  await boss.work<{ runId: string }>(TRIAGE_QUEUE, async ([job]) => void (await fresh(), await processTriage(sweepApp, job.data.runId, job.retryCount >= TRIAGE_RETRY.retryLimit)));

  // GitHub Project 등록, 작업 이슈, 이슈 가져오기(코드·상태 정의서 15.5·15.6).
  for (const queue of [GITHUB_PROJECT_ITEM_QUEUE, GITHUB_TASK_ISSUE_QUEUE, GITHUB_ISSUE_IMPORT_QUEUE]) await boss.createQueue(queue);
  await boss.work<{ itemId: number }>(GITHUB_PROJECT_ITEM_QUEUE, async ([job]) => void (await fresh(), await processProjectItem(sweepApp, job.data.itemId)));
  await boss.work<{ linkId: string }>(GITHUB_TASK_ISSUE_QUEUE, async ([job]) => void (await fresh(), await processTaskIssue(sweepApp, job.data.linkId)));
  await boss.work<{ projectId: string; repositoryId?: string }>(GITHUB_ISSUE_IMPORT_QUEUE, async ([job]) => void (await fresh(), await processIssueImport(sweepApp, job.data.projectId, job.data.repositoryId)));

  // 처리 도중 멈춘 이관·작업 이슈(코드·상태 정의서 10.1·15.6). 워커가 GitHub 호출 도중 멈추면 큐는 다시 불러도 상태가 in_progress 라 아무 일도 하지 않는다.
  await boss.createQueue(GITHUB_STALE_QUEUE);
  await boss.work(GITHUB_STALE_QUEUE, async () => {
    await fresh();
    await runSteps("멈춘 이관 정리", {
      transfers: () => sweepStaleTransfers(sweepApp),
      taskIssues: () => sweepStaleTaskIssues(sweepApp),
    });
  });
  await boss.schedule(GITHUB_STALE_QUEUE, "*/5 * * * *");

  // SLA 경고·초과(코드·상태 정의서 14.4).
  await boss.createQueue(SLA_SWEEP_QUEUE);
  await boss.work(SLA_SWEEP_QUEUE, async () => void (await sweepSla(sweepApp)));
  await boss.schedule(SLA_SWEEP_QUEUE, "*/5 * * * *");
  await boss.createQueue(OPS_AUTOMATION_QUEUE);
  await boss.work(OPS_AUTOMATION_QUEUE, async () => void (await sweepOpsAutomation(sweepApp)));
  await boss.schedule(OPS_AUTOMATION_QUEUE, "*/5 * * * *");

  // 외부 알림 채널 발송(코드·상태 정의서 20.3). 일시 오류는 던져서 다시 시도한다.
  await boss.createQueue(CHANNEL_QUEUE);
  await boss.work<{ deliveryId: string }>(CHANNEL_QUEUE, async ([job]) => void (await deliverChannel(sweepApp, job.data.deliveryId, job.retryCount)));

  // 메일 수신(코드·상태 정의서 13.2).
  await boss.createQueue(MAIL_INBOUND_QUEUE);
  await boss.work<{ inboundId: string }>(MAIL_INBOUND_QUEUE, async ([job]) => void (await processInbound(sweepApp, job.data.inboundId)));

  await beat();
  const timer = setInterval(() => {
    beat().catch((error) => logError("[worker] 생존 신호 실패", error));
  }, options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);

  return {
    boss,
    async stop() {
      clearInterval(timer);
      await boss.stop();
      await close();
    },
  };
}
