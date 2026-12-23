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
});
export type ReviewSnapshot = z.infer<typeof reviewSnapshot>;
export type WorkInput = z.infer<typeof workInput>;
export type WorkRecord = {
  id: string;
  author: string;
  createdAt: string;
  action: WorkInput;
  review?: ReviewSnapshot;
  recipient?: string;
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
