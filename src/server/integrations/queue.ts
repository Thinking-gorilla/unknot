import { PgBoss } from "pg-boss";
import { logError } from "../http/errors";
import type { Db } from "../services/accounts";

export const MAIL_QUEUE = "mail.send";
export const MAIL_INBOUND_QUEUE = "mail.inbound";
export const SLA_SWEEP_QUEUE = "sla.sweep";
export const CLEANUP_UPLOADS_QUEUE = "cleanup.uploads";
export const CLEANUP_THROTTLES_QUEUE = "cleanup.throttles";
export const WAITING_SWEEP_QUEUE = "tickets.waiting_sweep";
export const GITHUB_TRANSFER_QUEUE = "github.transfer";
export const GITHUB_WEBHOOK_QUEUE = "github.webhook";
export const GITHUB_PROJECT_ITEM_QUEUE = "github.project_item";
export const GITHUB_TASK_ISSUE_QUEUE = "github.task_issue";
export const GITHUB_ISSUE_IMPORT_QUEUE = "github.issue_import";
export const GITHUB_RETRY = { retryLimit: 5, retryDelay: 60, retryBackoff: true } as const;
export const TRIAGE_QUEUE = "triage.run";
export const TRIAGE_RETRY = { retryLimit: 3, retryDelay: 30, retryBackoff: true } as const;
export const MAIL_RETRY = { retryLimit: 5, retryDelay: 60, retryBackoff: true } as const;
export const CHANNEL_QUEUE = "channel.deliver";
export const CHANNEL_RETRY = { retryLimit: 5, retryDelay: 60, retryBackoff: true } as const;

export type RetryPolicy = { retryLimit: number; retryDelay: number; retryBackoff: boolean };
export type SendOptions = { startAfter?: number; retry?: RetryPolicy };

/** 큐 작업 옵션. 재시도 정책을 따로 주지 않으면 GitHub 정책을 쓴다. */
export const sendOptionsOf = (options: SendOptions = {}) => ({ ...(options.retry ?? GITHUB_RETRY), ...(options.startAfter ? { startAfter: options.startAfter } : {}) });

export type Queue = {
  /** 발송 기록을 만든 트랜잭션 안에서 부른다. 업무 행과 작업이 함께 저장되거나 함께 버려진다. */
  sendMail(tx: Db, deliveryPublicId: string): Promise<void>;
  /** 업무 작업(이관, 웹훅 처리). 업무 행과 같은 트랜잭션에서 부른다. */
  send(tx: Db, queue: string, data: Record<string, unknown>, options?: SendOptions): Promise<void>;
  stop(): Promise<void>;
};

type PgClient = { query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> };

/** Drizzle 트랜잭션이 쓰는 연결로 pg-boss 가 SQL 을 실행하게 한다. */
export function executorOf(tx: Db) {
  const client = (tx as unknown as { session: { client: PgClient } }).session.client;
  return { executeSql: (text: string, values?: unknown[]) => client.query(text, values) as Promise<{ rows: never[] }> };
}

export function createQueue(connectionString: string): Queue {
  let ready: Promise<PgBoss> | undefined;
  /** 이 프로세스가 이미 만든(있는 것을 확인한) 큐. 넣을 때마다 다시 확인하지 않는다. */
  const known = new Set<string>([MAIL_QUEUE]);
  const boss = () => {
    if (ready) return ready;
    const attempt = (async () => {
      // 웹은 작업을 넣기만 한다. 감독·예약은 워커가 한다.
      const instance = new PgBoss({ connectionString, supervise: false, schedule: false, max: 2, createSchema: false });
      instance.on("error", (error) => logError("[queue]", error));
      await instance.start();
      await instance.createQueue(MAIL_QUEUE);
      return instance;
    })();
    ready = attempt;
    // 시작에 실패하면 그 실패를 붙들고 있지 않는다. 다음 요청이 다시 시작을 시도한다.
    attempt.catch(() => {
      if (ready === attempt) ready = undefined;
    });
    return attempt;
  };
  return {
    async sendMail(tx, deliveryPublicId) {
      await (await boss()).send(MAIL_QUEUE, { deliveryId: deliveryPublicId }, { ...MAIL_RETRY, db: executorOf(tx) });
    },
    async send(tx, queue, data, options = {}) {
      const instance = await boss();
      if (!known.has(queue)) {
        await instance.createQueue(queue);
        known.add(queue);
      }
      await instance.send(queue, data, { ...sendOptionsOf(options), db: executorOf(tx) });
    },
    async stop() {
      const started = ready;
      ready = undefined;
      if (started) await (await started.catch(() => null))?.stop({ graceful: false });
    },
  };
}
