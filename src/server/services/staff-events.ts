import { sql } from "drizzle-orm";
import type { Notification, Pool, PoolClient } from "pg";
import type { App } from "../app";
import { isStaff, resolveSession, type Actor } from "../auth/actor";
import { logError } from "../http/errors";
import type { Db } from "./accounts";

// 기존 DM 발행자와 같은 PostgreSQL 채널을 사용한다.
const TOPIC = "unknot_direct_messages";
const HEARTBEAT_MS = 20_000;
const STREAM_LIMIT = 8;
const encoder = new TextEncoder();

type StaffEvent = "change" | "ticket-intake";
type Event = { organizationId: number; userIds: number[]; kind?: StaffEvent };
type Listener = { ready: () => void; change: (kind: StaffEvent) => void; close: () => void };
const keyOf = (organizationId: number, userId: number) => `${organizationId}:${userId}`;

/** 커밋 뒤 수신자에게 변경 신호만 보낸다. */
export async function publishStaffEvent(tx: Db, organizationId: number, userIds: number[], kind: StaffEvent) {
  // NOTIFY 페이로드가 PostgreSQL의 크기 제한을 넘지 않도록 나눈다.
  for (let offset = 0; offset < userIds.length; offset += 200) {
    const event: Event = { organizationId, userIds: userIds.slice(offset, offset + 200), kind };
    await tx.execute(sql`select pg_notify(${TOPIC}, ${JSON.stringify(event)})`);
  }
}

class StaffEventListener {
  private readonly listeners = new Map<string, Set<Listener>>();
  private connection: PoolClient | null = null;
  private connecting = false;
  private stopped = false;

  constructor(private readonly pool: Pool) {}

  /** 서버가 내려간다. 열린 스트림을 모두 끝내고 새 구독은 받지 않는다. 브라우저는 새 서버에 다시 연결한다. */
  shutdown() {
    this.stopped = true;
    this.disconnect(this.connection ?? undefined);
  }

  subscribe(actor: Actor, listener: Listener) {
    const key = keyOf(actor.organizationId, actor.userId);
    const group = this.listeners.get(key) ?? new Set<Listener>();
    if (this.stopped || group.size >= STREAM_LIMIT) {
      queueMicrotask(listener.close);
      return () => {};
    }
    group.add(listener);
    this.listeners.set(key, group);
    if (this.connection && !this.connecting) queueMicrotask(listener.ready);
    else void this.connect();

    return () => {
      group.delete(listener);
      if (!group.size && this.listeners.get(key) === group) this.listeners.delete(key);
      if (!this.listeners.size && this.connection && !this.connecting) {
        const connection = this.connection;
        this.connection = null;
        connection.release(true);
      }
    };
  }

  private async connect() {
    if (this.connecting) return;
    this.connecting = true;
    let connection: PoolClient | undefined;
    try {
      connection = await this.pool.connect();
      this.connection = connection;
      connection.on("notification", this.receive);
      const broken = () => this.disconnect(connection);
      connection.on("error", broken);
      connection.on("end", broken);
      await connection.query(`LISTEN "${TOPIC}"`);
      if (this.connection !== connection) return;
      if (!this.listeners.size) {
        this.connection = null;
        connection.release(true);
        return;
      }
      // The browser refreshes its snapshot when LISTEN is active, including after reconnect.
      for (const group of this.listeners.values()) for (const listener of group) listener.ready();
    } catch (error) {
      logError("[staff-events] 변경 신호 구독 실패", error);
      if (!connection || this.connection === connection) this.disconnect(connection);
    } finally {
      this.connecting = false;
    }
  }

  private disconnect(connection: PoolClient | undefined) {
    if (connection && this.connection !== connection) return;
    this.connection = null;
    connection?.release(true);
    const groups = [...this.listeners.values()];
    this.listeners.clear();
    for (const group of groups) for (const listener of group) listener.close();
  }

  private receive = ({ channel, payload }: Notification) => {
    if (channel !== TOPIC || !payload) return;
    let event: Event;
    try {
      event = JSON.parse(payload);
      if (!Number.isSafeInteger(event.organizationId) || !Array.isArray(event.userIds)) return;
    } catch {
      return;
    }
    const kind = event.kind ?? "change";
    if (kind !== "change" && kind !== "ticket-intake") return;
    for (const userId of event.userIds) {
      const group = this.listeners.get(keyOf(event.organizationId, userId));
      if (group) for (const listener of group) listener.change(kind);
    }
  };
}

const listeners = new WeakMap<Pool, StaffEventListener>();

/**
 * Next 는 종료 신호를 받으면 열린 요청이 끝나기를 기다린다. 스트림은 스스로 끝나지 않으므로 여기서 닫지 않으면
 * 배포할 때마다 Docker 가 강제로 끝낼 때까지 서버가 멈춰 있는다.
 */
export function closeOnShutdown(hub: { shutdown(): void }) {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      hub.shutdown();
      // 종료를 맡은 다른 처리기가 없으면(once 라 이 처리기는 이미 빠졌다) 기본 동작대로 끝낸다.
      if (!process.listenerCount(signal)) process.kill(process.pid, signal);
    });
  }
}

export function staffEventStream(app: App, actor: Actor, request: Request) {
  let hub = listeners.get(app.pool);
  if (!hub) {
    hub = new StaffEventListener(app.pool);
    listeners.set(app.pool, hub);
    closeOnShutdown(hub);
  }
  const broker = hub;
  let stop = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let active = true;
      let checking = false;
      const pending = new Set<StaffEvent>();
      let unsubscribe = () => {};
      const cleanup = () => {
        if (!active) return false;
        active = false;
        clearInterval(timer);
        unsubscribe();
        request.signal.removeEventListener("abort", close);
        return true;
      };
      const close = () => { if (cleanup()) controller.close(); };
      stop = cleanup;
      const push = (chunk: string) => {
        if (!active) return;
        if ((controller.desiredSize ?? 0) <= 0) close();
        else controller.enqueue(encoder.encode(chunk));
      };
      const refresh = async (...changes: StaffEvent[]) => {
        for (const kind of changes) pending.add(kind);
        if (!active || checking) return;
        checking = true;
        try {
          const viewer = await resolveSession(app, request.headers, { touch: false });
          if (!active) return;
          if (!viewer || !isStaff(viewer.role) || viewer.userId !== actor.userId || viewer.organizationId !== actor.organizationId) {
            close();
            return;
          }
          push(pending.size ? [...pending].map((kind) => `event: ${kind}\ndata: {}\n\n`).join("") : ": heartbeat\n\n");
          pending.clear();
        } catch (error) {
          // 세션 조회가 일시적으로 실패했다. 스트림을 닫으면 브라우저가 잠시 뒤 다시 연결한다.
          logError("[staff-events] 세션 확인 실패", error);
          close();
        } finally {
          checking = false;
        }
      };
      const timer = setInterval(() => void refresh(), HEARTBEAT_MS);
      if (request.signal.aborted) { close(); return; }
      request.signal.addEventListener("abort", close, { once: true });
      push("retry: 3000\n: connected\n\n");
      unsubscribe = broker.subscribe(actor, {
        ready: () => void refresh("change", "ticket-intake"),
        change: (kind) => void refresh(kind),
        close,
      });
    },
    cancel() { stop(); },
  }, { highWaterMark: 4 });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
      // 스트림이 끝나면 연결도 닫는다. 남겨 두면 브라우저가 내려가는 서버에 같은 연결로 다시 붙어 종료를 붙잡는다.
      Connection: "close",
    },
  });
}
