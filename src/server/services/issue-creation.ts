import { and, eq, isNull, lt, or, type AnyColumn } from "drizzle-orm";
import type { App } from "../app";
import { githubInstallations, githubRepositories } from "../db/schema";
import { logError } from "../http/errors";
import { GitHubError, type GitHubIssue } from "../integrations/github";
import type { Db } from "./accounts";
import { TRANSFER_STALE_MS } from "./development";

/**
 * GitHub 이슈를 한 번만 만드는 규칙(코드·상태 정의서 10.1·15.6). 티켓 이관(github.ts)과 작업 이슈(task-issues.ts)가 함께 쓴다.
 * 표와 이력·알림·권한은 서로 달라 각 파일에 두고, 여기에는 같아야 하는 판단만 둔다.
 */

const MAX_ATTEMPTS = 5;
export const STALE_MESSAGE = "처리 도중 멈췄습니다. GitHub에 이슈가 만들어졌는지 다시 대조하세요.";
export const duplicateMarkerMessage = (count: number) => `같은 식별표의 이슈가 ${count}건입니다.`;

type Failure = { kind: GitHubError["kind"]; message: string };
export type FailStatus = "not_created" | "needs_review" | "queued";

export async function repoContext(db: Db, repositoryId: number) {
  const [row] = await db
    .select({ repo: githubRepositories, installation: githubInstallations })
    .from(githubRepositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, githubRepositories.installationRef))
    .where(eq(githubRepositories.id, repositoryId));
  return row;
}

/** 식별표가 든, unknot 이 만든 이슈. */
export async function markedIssues(app: App, context: { repo: { fullName: string }; installation: { installationId: number } }, marker: string) {
  return (await app.github!.findIssuesByMarker(context.installation.installationId, context.repo.fullName, marker)).filter((issue) => issue.byApp);
}

/**
 * 만들기 전에 식별표로 기존 이슈를 대조해, 응답 유실 뒤 다시 돌아도 이슈를 두 번 만들지 않는다.
 * 일시 오류(생성 안 됨이 확실)는 큐가 다시 시도하게 던지고, 결과 불명은 확인 필요로 둔다.
 */
export async function createIssueOnce(
  app: App,
  context: { repo: { fullName: string }; installation: { installationId: number } },
  row: { marker: string; title: string; body: string; attempts: number },
  on: { linked(issue: GitHubIssue, reconciled: boolean): Promise<void>; failed(status: FailStatus, error: Failure): Promise<void> },
) {
  try {
    const existing = await markedIssues(app, context, row.marker);
    if (existing.length > 1) {
      await on.failed("needs_review", { kind: "unknown", message: duplicateMarkerMessage(existing.length) });
      return "needs_review" as const;
    }
    const issue = existing[0] ?? (await app.github!.createIssue(context.installation.installationId, context.repo.fullName, { title: row.title, body: row.body }));
    await on.linked(issue, !!existing[0]);
    return "linked" as const;
  } catch (error) {
    const gerror = error instanceof GitHubError ? error : new GitHubError("unknown", "처리 중 오류");
    if (gerror.kind === "temporary" && row.attempts < MAX_ATTEMPTS) {
      await on.failed("queued", gerror);
      throw gerror;
    }
    const status = gerror.kind === "unknown" || gerror.kind === "temporary" ? ("needs_review" as const) : ("not_created" as const);
    await on.failed(status, gerror);
    return status;
  }
}

/** 진행 중으로 오래 남은 행의 조건. */
export const staleCondition = (app: App, table: { status: AnyColumn; lastAttemptAt: AnyColumn }) =>
  and(eq(table.status, "in_progress"), or(isNull(table.lastAttemptAt), lt(table.lastAttemptAt, new Date(app.now().getTime() - TRANSFER_STALE_MS))));

/** 멈춘 행을 하나씩 넘긴다. 하나가 실패해도 나머지는 계속한다. */
export async function moveStale(ids: number[], label: string, move: (id: number) => Promise<boolean>) {
  let moved = 0;
  for (const id of ids) {
    try {
      if (await move(id)) moved++;
    } catch (error) {
      logError(`[worker] 멈춘 ${label} 정리 실패 (id=${id})`, error);
    }
  }
  return { moved };
}
