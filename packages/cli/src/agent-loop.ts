import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { RemoteError } from "./errors.js";
import { mask } from "./shared/mask.js";
import { actions, canStop, OUTDATED_MESSAGE, specSchema, type Assignment, type Report, type Spec } from "./shared/protocol.js";

/**
 * 로컬 에이전트의 수신·보고 순서. 서버 호출과 실제 실행을 밖에서 받아, AI 도구나 서버 없이 시험할 수 있다.
 *
 * - 실행 중 보고가 실패해도 바로 멈추지 않는다. 중지할 수 있는 동작만, 보고하지 못한 시간이 lost를 넘으면 멈춘다
 *   (서버는 45초 동안 보고가 없으면 실행을 실패로 닫는다).
 * - 요청 한도(429)를 받으면 서버가 알려 준 시각까지 기다린다.
 * - 결과는 실제로 일어난 일을 보고한다. 끝까지 실행됐으면 중지 신호가 왔더라도 성공이다.
 * - 마지막 보고는 전달될 때까지 다시 보낸다. 그동안 새 작업을 받지 않는다.
 */
export const TIMING = {
  /** 새 작업 확인과 실행 중 보고 간격 */
  poll: 2500,
  /** 연결 오류 뒤 다시 확인할 때까지 */
  retry: 5000,
  /** 이 시간 동안 한 번도 보고하지 못하면 중지할 수 있는 동작을 멈춘다 */
  lost: 40_000,
  /** 요청 한도 등으로 기다리는 최대 시간 */
  backoff: 60_000,
  /** 마지막 보고를 다시 보내는 간격의 시작과 최대, 포기할 때까지의 시간 */
  finalStep: 2000, finalMax: 30_000, finalWindow: 10 * 60_000,
};

export type SyncResult = { job?: unknown; stop?: boolean; outdated?: boolean };
export type Running = { signal: AbortSignal; log: (text: string) => void; state: Report };
export type Loop = {
  sync: (report?: Report) => Promise<SyncResult>;
  /** 이 PC에서 실행할 수 있는 요청인지 확인한다. 안 되면 사유를 던진다. */
  validate: (spec: Spec) => void;
  /** 실제 실행. 결과는 state에 채우고, 실패하면 던진다. */
  work: (job: Assignment, running: Running) => Promise<void>;
  print?: (text: string) => void;
  /** 대기. signal이 끊기면 바로 돌아온다(던지지 않는다). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** 새 작업을 확인하기 전에 부른다(도구 목록 갱신 등). */
  refresh?: () => Promise<void>;
  timing?: Partial<typeof TIMING>;
};

const assignment = z.strictObject({ id: z.uuid(), taskId: z.uuid(), version: z.number().int().positive(), spec: specSchema });
const pause = (ms: number, signal?: AbortSignal) => wait(ms, undefined, { signal }).then(() => undefined, () => undefined);
const reason = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? mask(error.message.split("\n")[0]).slice(0, 240) : fallback;

/** 보고 크기를 서버 한도에 맞춘다. 한도를 넘는 보고는 서버가 받지 않아 결과가 통째로 사라진다. */
export function fit(state: Report): Report {
  return { ...state, log: state.log.slice(-5000), result: state.result?.slice(-18000), diff: state.diff?.slice(0, 15000) };
}

export function createLoop(loop: Loop) {
  const T = { ...TIMING, ...loop.timing };
  const print = loop.print ?? ((text: string) => console.log(text));
  const sleep = loop.sleep ?? pause;
  const now = loop.now ?? Date.now;
  const quit = new AbortController();
  let current: { cancel: AbortController; stoppable: boolean; why?: "server" | "lost" | "quit" } | undefined;

  /** 다음 시도까지 기다릴 시간. 서버가 한도가 풀리는 시각을 알려 주면 그때까지 기다린다. */
  const delay = (error: unknown, fallback: number) => {
    const retryAt = error instanceof RemoteError ? error.detail.retryAt : undefined;
    return retryAt === undefined ? fallback : Math.min(T.backoff, Math.max(fallback, retryAt - now()));
  };

  /** 마지막 보고를 전달한다. 서버는 만료된 실행의 첫 결과를 받으므로, 연결이 돌아올 때까지 다시 보낸다. */
  async function deliver(state: Report) {
    const report = fit(state);
    const started = now();
    for (let attempt = 0; ; attempt++) {
      try {
        await loop.sync(report);
        return true;
      } catch (error) {
        const again = !(error instanceof RemoteError) || error.temporary;
        if (!again || quit.signal.aborted || now() - started >= T.finalWindow) {
          print("실행 결과를 서버에 보고하지 못했습니다(" + reason(error, "연결 실패") + "). 결과: " + (report.finish ?? "") + "\n" + report.log);
          return false;
        }
        await sleep(delay(error, Math.min(T.finalMax, T.finalStep * 2 ** attempt)), quit.signal);
      }
    }
  }

  /** 받은 작업 하나를 실행하고 결과를 보고한다. 던지지 않는다. */
  async function runJob(raw: unknown): Promise<Report | undefined> {
    const head = z.object({ id: z.uuid() }).safeParse(raw);
    if (!head.success) {
      print("서버가 보낸 작업을 읽을 수 없습니다. " + OUTDATED_MESSAGE);
      return undefined;
    }
    const state: Report = { jobId: head.data.id, log: "" };
    const log = (text: string) => {
      print(text);
      state.log = (state.log + new Date(now()).toLocaleTimeString("ko-KR") + "  " + text + "\n").slice(-5000);
    };
    // 서버는 작업을 넘긴 순간 실행 중으로 바꾼다. 이 PC에서 시작하지 못한 작업도 실패로 보고해 45초를 기다리지 않게 한다.
    const parsed = assignment.safeParse(raw);
    let job: Assignment;
    try {
      if (!parsed.success) throw Error("이 에이전트가 읽을 수 없는 작업 형식입니다. " + OUTDATED_MESSAGE);
      if (quit.signal.aborted) throw Error("에이전트를 종료해 실행하지 않았습니다.");
      job = parsed.data;
      loop.validate(job.spec);
    } catch (error) {
      state.finish = "failed";
      log(reason(error, "실행할 수 없는 작업입니다."));
      await deliver(state);
      return state;
    }

    const { action } = job.spec;
    const running = { cancel: new AbortController(), stoppable: canStop(action), why: undefined as "server" | "lost" | "quit" | undefined };
    current = running;
    const finished = new AbortController();
    const stop = (why: "server" | "lost") => {
      if (!running.stoppable || running.cancel.signal.aborted) return;
      running.why = why;
      running.cancel.abort();
    };
    const reporting = (async () => {
      let failedSince: number | undefined;
      let interval = T.poll;
      while (!finished.signal.aborted) {
        await sleep(interval, finished.signal);
        if (finished.signal.aborted) break;
        try {
          const answer = await loop.sync(fit({ jobId: job.id, log: state.log }));
          failedSince = undefined;
          interval = T.poll;
          if (answer.stop) stop("server");
        } catch (error) {
          // 한 번의 실패로 멈추지 않는다. 되돌릴 수 없는 동작(커밋, PR 게시)은 연결과 상관없이 끝까지 실행한다.
          failedSince ??= now();
          interval = Math.min(T.lost, delay(error, T.poll));
          if (now() - failedSince >= T.lost) stop("lost");
        }
      }
    })();
    try {
      log(actions[action] + " 시작");
      await loop.work(job, { signal: running.cancel.signal, log, state });
      // 여기까지 왔으면 실행은 끝난 것이다. 중지 신호가 늦게 왔더라도 실제 결과(성공)를 보고한다.
      state.finish = "success";
      log("완료");
    } catch (error) {
      const stopped = running.stoppable && running.cancel.signal.aborted;
      state.finish = stopped ? "cancelled" : "failed";
      const kept = " 적용된 변경은 작업 폴더에 남습니다.";
      if (!stopped) log(reason(error, "실행 실패"));
      else if (running.why === "lost") log("서버에 " + Math.round(T.lost / 1000) + "초 동안 보고하지 못해 실행을 중지했습니다." + kept);
      else if (running.why === "quit") log("에이전트를 종료해 실행을 중지했습니다." + kept);
      else log("실행을 중지했습니다." + kept);
    } finally {
      finished.abort();
      await reporting;
      current = undefined;
    }
    await deliver(state);
    return state;
  }

  /** 종료할 때까지 작업을 받는다. 서버와 버전이 다르면 "outdated"로 끝난다. */
  async function start(): Promise<"stopped" | "outdated"> {
    while (!quit.signal.aborted) {
      let interval = T.poll;
      try {
        await loop.refresh?.();
        const answer = await loop.sync();
        if (answer.outdated) {
          print(OUTDATED_MESSAGE);
          return "outdated";
        }
        if (answer.job) await runJob(answer.job);
      } catch (error) {
        print(reason(error, "연결 실패"));
        interval = delay(error, T.retry);
      }
      await sleep(interval, quit.signal);
    }
    return "stopped";
  }

  /** 종료 요청. 중지할 수 있는 동작만 멈추고, 되돌릴 수 없는 동작은 끝나기를 기다린다. */
  function stop() {
    quit.abort();
    if (current?.stoppable && !current.cancel.signal.aborted) {
      current.why = "quit";
      current.cancel.abort();
    }
  }

  return { start, stop, runJob, deliver };
}
