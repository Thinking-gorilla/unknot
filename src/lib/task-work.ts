import { z } from "zod";

const note = z.string().trim().min(1).max(6000);
const repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const sourceUrl = z.url().max(500).regex(
  /^https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*|(?!github\.com\/)[a-z0-9-]+(?:\.[a-z0-9-]+)*\/browse\/[A-Z][A-Z0-9_]*-[1-9]\d*)$/,
);
export const sourceInput = z.strictObject({ url: sourceUrl, title: z.string().trim().min(1).max(500) });
export const workInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attach"), ...sourceInput.shape }),
  z.strictObject({ kind: z.literal("detach"), url: sourceUrl }),
  z.strictObject({ kind: z.literal("analysis"), repo, sha, note, files: z.array(z.string().max(500)).min(1).max(30) }),
  z.strictObject({ kind: z.literal("change"), repo, sha, note }),
  z.strictObject({ kind: z.literal("verify"), repo, sha, passed: z.boolean(), note }),
  z.strictObject({ kind: z.literal("review"), repo, number: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("qa"), repo, sha, before: sha, reproduced: z.boolean(), fixed: z.boolean(), regression: z.boolean(), note }),
  z.strictObject({ kind: z.literal("handoff"), repo: repo.nullable(), to: z.uuid(), note }),
  z.strictObject({ kind: z.literal("decision"), request: z.uuid(), accepted: z.boolean(), note }),
  z.strictObject({ kind: z.literal("log"), minutes: z.number().int().min(1).max(1440), note }),
  z.strictObject({ kind: z.literal("solution"), note }),
  z.strictObject({ kind: z.literal("sending"), url: sourceUrl, entry: z.uuid() }),
  z.strictObject({ kind: z.literal("posted"), url: sourceUrl, entry: z.uuid(), remoteId: z.string().min(1).max(120) }),
  z.strictObject({ kind: z.literal("not_sent"), url: sourceUrl, entry: z.uuid() }),
]);

export const reviewSnapshot = z.object({
  sha, base: sha, merged: z.boolean(), closed: z.boolean(), approved: z.boolean(), checksOk: z.boolean(),
  reviews: z.array(z.object({ author: z.string(), state: z.string(), body: z.string() })),
  /** PR의 head 브랜치 이름과, 다른 저장소(포크)에서 온 PR인지. 이 값을 넣기 전의 기록에는 없다. */
  branch: z.string().optional(), fork: z.boolean().optional(),
});
export type ReviewSnapshot = z.infer<typeof reviewSnapshot>;
export type WorkInput = z.infer<typeof workInput>;

/** 작업 전용 브랜치 이름. CLI와 로컬 에이전트가 이 이름으로 만들고, 서버는 이 브랜치의 PR만 작업의 PR로 받는다. */
export const taskBranch = (taskId: string) => "unknot/" + taskId;
/** 이 PR이 작업의 것인지. 같은 저장소의 작업 전용 브랜치에서 연 PR이어야 한다. */
export const ownPull = (review: ReviewSnapshot, taskId: string) => review.branch === taskBranch(taskId) && review.fork === false;

/**
 * 기록의 근거가 어디서 왔는지.
 * - self_reported: 실행한 사람의 PC가 보고한 값(코드 검증, 브라우저 QA). 서버는 다시 확인하지 않는다.
 * - github: 서버가 GitHub에서 직접 읽은 값(PR 상태).
 */
export type Evidence = "self_reported" | "github";
export const evidenceOf = (action: WorkInput): Evidence | undefined =>
  action.kind === "verify" || action.kind === "qa" ? "self_reported" : action.kind === "review" ? "github" : undefined;

export type WorkRecord = {
  id: string;
  author: string;
  /** 기록한 사람. 본인의 공수만 Jira에 남길 수 있다. */
  authorId?: string;
  createdAt: string;
  action: WorkInput;
  review?: ReviewSnapshot;
  recipient?: string;
  /** 서버가 읽을 때 붙인다. 저장하지 않는다. */
  evidence?: Evidence;
};
export type TaskWork = {
  sources: z.infer<typeof sourceInput>[];
  events: WorkRecord[];
  missing: string[];
  viewer: string;
  repositories: string[];
};

export function pendingHandoffs(events: WorkRecord[]) {
  const decided = new Set(events.flatMap(({ action }) => action.kind === "decision" ? [action.request] : []));
  return events.filter(({ id, action }) => action.kind === "handoff" && !decided.has(id));
}

/** 시간순 기록에서 저장소마다 현재 변경에 해당하는 근거만 사용한다. */
export function completionGaps(events: WorkRecord[]) {
  type Checks = { sha: string; verified?: boolean; review?: ReviewSnapshot; qa?: boolean };
  const current = new Map<string, Checks>();
  const sending = new Set<string>();
  for (const { action, review } of events) {
    if ("entry" in action) {
      const key = action.entry + "|" + action.url;
      if (action.kind === "sending") sending.add(key);
      else sending.delete(key);
    } else if (action.kind === "review") {
      if (!review) continue;
      const state = current.get(action.repo);
      if (!state || state.sha !== review.sha) current.set(action.repo, { sha: review.sha, review });
      else {
        if (state.review?.base !== review.base) state.qa = false;
        state.review = review;
      }
    } else if (action.kind === "change" || action.kind === "verify") {
      const prior = current.get(action.repo);
      const state = prior?.sha === action.sha ? prior : { sha: action.sha };
      if (action.kind === "verify") state.verified = action.passed;
      current.set(action.repo, state);
    } else if (action.kind === "qa") {
      const state = current.get(action.repo);
      if (state && state.sha === action.sha && state.review?.base === action.before) {
        state.qa = action.reproduced && action.fixed && action.regression;
      }
    }
  }
  const missing: string[] = [];
  for (const [name, state] of current) {
    const required = [];
    if (!state.verified) required.push("코드 검증");
    if (!state.review?.approved) required.push("리뷰 승인");
    if (state.review && !state.review.checksOk) required.push("CI 통과");
    if (!state.review?.merged) required.push("PR 병합");
    if (!state.qa) required.push("수정 전후·회귀 QA");
    if (required.length) missing.push(name + " · " + required.join(", "));
  }
  if (sending.size) missing.push("외부 전송 확인");
  if (pendingHandoffs(events).length) missing.push("인계 응답");
  return missing;
}
