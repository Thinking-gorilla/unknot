import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { githubRepositories, githubTransfers, teams, tickets, triageDecisions, triageRuns, users, type TicketType, type TriageRedactions } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { AiError, redact } from "../integrations/ai";
import type { Tx } from "./accounts";
import { audit } from "./audit";
import { iso } from "./paging";
import { updateTicket } from "./ticket-ops";
import { findVisible, ticketNumber, TICKET_TYPES } from "./tickets";
import { enqueueTriage, triageEnabled } from "./triage-run";
import { analysisInput, collectAnalysisEvidence, routingAnalysis, saveAnalysis } from "./ticket-analysis";
import { ticketScope } from "./scope";

/** AI 분류 추천(API 명세 16.1, 코드·상태 정의서 12.1~12.2). */

const NO_ID = "00000000-0000-0000-0000-000000000000";
const LIST_LIMIT = 20;

export const decisionInput = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    action: z.enum(["accept", "modify"]),
    runId: uuid.optional(),
    type: z.enum(TICKET_TYPES).optional(),
    teamId: uuid.nullable().optional(),
    reason: text(500),
  })
  .superRefine((value, ctx) => {
    if (value.action === "accept") {
      if (!value.runId) ctx.addIssue({ code: "custom", path: ["runId"], params: { code: "REQUIRED" }, message: "REQUIRED" });
      if (value.type !== undefined) ctx.addIssue({ code: "custom", path: ["type"], params: { code: "NOT_ALLOWED" }, message: "NOT_ALLOWED" });
      if (value.teamId !== undefined) ctx.addIssue({ code: "custom", path: ["teamId"], params: { code: "NOT_ALLOWED" }, message: "NOT_ALLOWED" });
    } else if (value.type === undefined && value.teamId === undefined) {
      ctx.addIssue({ code: "custom", path: ["type"], params: { code: "REQUIRED" }, message: "REQUIRED" });
    }
  });

async function staffTicket(app: App, actor: Actor, publicId: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  return findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(publicId).data ?? NO_ID));
}

type Run = typeof triageRuns.$inferSelect;
type Names = { teams: Map<number, { id: string; name: string }>; users: Map<number, string> };

async function namesOf(app: App, teamIds: (number | null)[], userIds: (number | null)[]): Promise<Names> {
  const t = [...new Set(teamIds.filter((v): v is number => v !== null))];
  const u = [...new Set(userIds.filter((v): v is number => v !== null))];
  const teamRows = t.length ? await app.db.select({ id: teams.id, publicId: teams.publicId, name: teams.name }).from(teams).where(inArray(teams.id, t)) : [];
  const userRows = u.length ? await app.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, u)) : [];
  return {
    teams: new Map(teamRows.map((r) => [r.id, { id: r.publicId, name: r.name }])),
    users: new Map(userRows.map((r) => [r.id, r.name])),
  };
}

const teamOf = (names: Names, id: number | null) => (id === null ? null : (names.teams.get(id) ?? null));

function runView(run: Run, names: Names) {
  return {
    id: run.publicId,
    status: run.status,
    model: run.model,
    recommendation:
      run.status === "succeeded" && run.recommendedType
        ? { type: run.recommendedType, team: teamOf(names, run.recommendedTeamId), confidence: run.confidence ?? 0, rationale: run.rationale }
        : null,
    redactions: run.redactions,
    error: run.error,
    requestedBy: run.requestedBy ? { name: names.users.get(run.requestedBy) ?? "" } : null,
    createdAt: iso(run.createdAt),
    finishedAt: run.finishedAt ? iso(run.finishedAt) : null,
  };
}

export async function getTriage(app: App, actor: Actor, ticketPublicId: string) {
  const ticket = await staffTicket(app, actor, ticketPublicId);
  const runs = await app.db.select().from(triageRuns).where(eq(triageRuns.ticketId, ticket.id)).orderBy(desc(triageRuns.id)).limit(LIST_LIMIT);
  const decisions = await app.db
    .select()
    .from(triageDecisions)
    .where(eq(triageDecisions.ticketId, ticket.id))
    .orderBy(desc(triageDecisions.id))
    .limit(LIST_LIMIT);
  const names = await namesOf(
    app,
    [ticket.teamId, ...runs.map((r) => r.recommendedTeamId), ...decisions.flatMap((d) => [d.beforeTeamId, d.afterTeamId])],
    [...runs.map((r) => r.requestedBy), ...decisions.map((d) => d.decidedBy)],
  );
  const currentInput = runs.some((run) => run.analysis) ? await analysisInput(app.db, ticket) : null;
  const routed = await app.db.select({
    id: githubTransfers.publicId, repository: githubRepositories.fullName, reason: githubTransfers.routingReason,
    runId: triageRuns.publicId, decidedBy: users.name, at: githubTransfers.createdAt,
  }).from(githubTransfers).innerJoin(triageRuns, eq(triageRuns.id, githubTransfers.triageRunId))
    .innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
    .innerJoin(users, eq(users.id, githubTransfers.createdBy)).where(eq(githubTransfers.ticketId, ticket.id))
    .orderBy(desc(githubTransfers.id)).limit(LIST_LIMIT);
  const issueRepositories = [...new Set(runs.flatMap((run) => run.analysis?.issues.map((issue) => issue.repositoryId) ?? []))];
  const issueNumbers = [...new Set(runs.flatMap((run) => run.analysis?.issues.map((issue) => issue.number) ?? []))];
  const linked = issueRepositories.length ? await app.db.select({
    repositoryId: githubRepositories.publicId, issueNumber: githubTransfers.issueNumber,
    id: tickets.publicId, number: tickets.number,
  }).from(githubTransfers).innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId)).where(and(
      await ticketScope(app.db, actor), eq(githubTransfers.status, "linked"),
      inArray(githubRepositories.publicId, issueRepositories), inArray(githubTransfers.issueNumber, issueNumbers),
    )) : [];
  const linkedTickets = new Map(linked.map(({ repositoryId, issueNumber, id, number }) => [
    `${repositoryId}:${issueNumber}`, { id, number: ticketNumber(number) },
  ]));
  const runIds = new Map(runs.map((r) => [r.id, r.publicId]));
  const missingRuns = decisions.map((d) => d.runId).filter((id): id is number => id !== null && !runIds.has(id));
  if (missingRuns.length) {
    for (const r of await app.db.select({ id: triageRuns.id, publicId: triageRuns.publicId }).from(triageRuns).where(inArray(triageRuns.id, missingRuns))) {
      runIds.set(r.id, r.publicId);
    }
  }
  return {
    enabled: await triageEnabled(app, app.db, ticket),
    current: { type: ticket.type, team: teamOf(names, ticket.teamId) },
    runs: runs.map((r) => {
      if (!r.analysis) return { ...runView(r, names), analysis: null };
      const { projectId, inputKey, ...view } = r.analysis;
      return {
        ...runView(r, names),
        analysis: { ...view, current: projectId === ticket.projectId && inputKey === currentInput?.key,
          issues: view.issues.map((issue) => ({ ...issue, linkedTicket: linkedTickets.get(`${issue.repositoryId}:${issue.number}`) ?? null })),
        },
      };
    }),
    routingDecisions: routed.map((row) => ({ ...row, at: iso(row.at) })),
    decisions: decisions.map((d) => ({
      id: d.publicId,
      action: d.action,
      runId: d.runId ? (runIds.get(d.runId) ?? null) : null,
      before: { type: d.beforeType, team: teamOf(names, d.beforeTeamId) },
      after: { type: d.afterType, team: teamOf(names, d.afterTeamId) },
      reason: d.reason,
      decidedBy: { name: names.users.get(d.decidedBy) ?? "" },
      createdAt: iso(d.createdAt),
    })),
  };
}

/** 다시 추천. 새 실행이면 202, 같은 키나 진행 중인 실행이면 200. */
export async function requestTriage(app: App, actor: Actor, ticketPublicId: string, key: string) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  const { run, created } = await app.db.transaction(async (tx) => {
    const ticket = await findVisible(app, actor, eq(tickets.publicId, uuid.safeParse(ticketPublicId).data ?? NO_ID), tx, true);
    if (!(await triageEnabled(app, tx, ticket))) throw fail("AI_TRIAGE_DISABLED");
    return enqueueTriage(app, tx, ticket, key, actor.userId);
  });
  const names = await namesOf(app, [run.recommendedTeamId], [run.requestedBy]);
  return { created, run: runView(run, names) };
}

/** 분류 결정. 유형·팀 변경은 PATCH /tickets/{id}와 같은 규칙이고, 결정 기록은 같은 트랜잭션이다. */
export async function decideTriage(app: App, actor: Actor, ticketPublicId: string, input: z.infer<typeof decisionInput>, requestId: string) {
  const ticket = await staffTicket(app, actor, ticketPublicId);
  if (ticket.status === "closed") throw fail("TICKET_CLOSED");
  let run: Run | null = null;
  if (input.runId) {
    [run] = await app.db.select().from(triageRuns).where(and(eq(triageRuns.publicId, input.runId), eq(triageRuns.ticketId, ticket.id)));
    if (!run) throw invalid("runId", "NOT_ALLOWED");
    if (input.action === "accept" && run.status !== "succeeded") throw invalid("runId", "NOT_ALLOWED");
  }
  let type = input.type;
  let teamId = input.teamId;
  if (input.action === "accept" && run) {
    type = run.recommendedType ?? undefined;
    if (run.recommendedTeamId) {
      const [team] = await app.db.select().from(teams).where(and(eq(teams.id, run.recommendedTeamId), eq(teams.isActive, true)));
      if (!team) throw invalid("runId", "NOT_ALLOWED");
      teamId = team.publicId;
    }
  }
  return updateTicket(app, actor, ticketPublicId, { expectedVersion: input.expectedVersion, type, teamId }, requestId, async (tx: Tx, before, set) => {
    if (input.action === "accept" && run?.analysis) await routingAnalysis(tx, before, run.publicId);
    const afterType: TicketType = set.type ?? before.type;
    const afterTeamId = set.teamId !== undefined ? set.teamId : before.teamId;
    const [decision] = await tx
      .insert(triageDecisions)
      .values({
        ticketId: before.id,
        runId: run?.id ?? null,
        action: input.action,
        beforeType: before.type,
        afterType,
        beforeTeamId: before.teamId,
        afterTeamId,
        reason: input.reason,
        decidedBy: actor.userId,
      })
      .returning();
    await audit(tx, { actor, requestId }, {
      action: "ticket.triage_decided",
      targetType: "ticket",
      targetId: before.publicId,
      before: { type: before.type, teamId: before.teamId },
      after: { type: afterType, teamId: afterTeamId, action: input.action, decisionId: decision.publicId },
      reason: input.reason,
    });
  });
}

// ── 워커 ───────────────────────────────────────────────────────

/**
 * 실행 하나를 처리한다. 일시 오류이고 마지막 시도가 아니면 다시 대기로 돌리고 던져서 큐가 다시 시도하게 한다.
 * 실패해도 티켓은 바꾸지 않는다(추천은 참고값이다).
 */
export async function processTriage(app: App, runPublicId: string, lastAttempt = true) {
  const started = await app.db.transaction(async (tx) => {
    const [run] = await tx.select().from(triageRuns).where(eq(triageRuns.publicId, runPublicId)).for("update");
    if (!run || (run.status !== "queued" && run.status !== "running")) return null;
    const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, run.ticketId));
    if (!app.ai || !(await triageEnabled(app, tx, ticket))) {
      await finish(tx, app, run, { status: "failed", error: "AI 분류 추천이 꺼져 있습니다." });
      return null;
    }
    const teamRows = await tx
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(and(eq(teams.organizationId, ticket.organizationId), eq(teams.isActive, true)))
      .orderBy(teams.id);
    await tx.update(triageRuns).set({ status: "running", attempts: run.attempts + 1, model: app.ai.model }).where(eq(triageRuns.id, run.id));
    return { run, ticket, teamRows };
  });
  if (!started) return "skipped" as const;
  const { run, ticket, teamRows } = started;
  const redactions: TriageRedactions = { email: 0, phone: 0, rrn: 0, card: 0, secret: 0 };
  try {
    const title = redact(ticket.title);
    const input = await analysisInput(app.db, ticket);
    const body = redact(input.body);
    for (const key of Object.keys(redactions) as (keyof TriageRedactions)[]) redactions[key] = title.counts[key] + body.counts[key];
    const keyed = teamRows.map((t, i) => ({ key: `team_${i + 1}`, id: t.id, name: redact(t.name).text }));
    const evidence = await collectAnalysisEvidence(app, ticket, title.text, body.text);
    const result = await app.ai!.recommend({ title: title.text, body: body.text, type: ticket.type, teams: keyed.map(({ key, name }) => ({ key, name })), context: evidence.context });
    await app.db.transaction(async (tx) => {
      const [current] = await tx.select().from(tickets).where(eq(tickets.id, ticket.id)).for("update");
      await finish(tx, app, run, {
        status: "succeeded",
        recommendedType: result.type,
        recommendedTeamId: keyed.find((t) => t.key === result.teamKey)?.id ?? null,
        confidence: result.confidence,
        rationale: result.rationale || null,
        redactions,
        analysis: saveAnalysis(result, evidence, ticket.projectId, input.key),
      });
      if (current?.projectId && current.projectId !== ticket.projectId && await triageEnabled(app, tx, current)) {
        await enqueueTriage(app, tx, current, `project:${current.version}`, null);
      }
    });
    return "succeeded" as const;
  } catch (error) {
    const message = (error instanceof AiError ? error.message : "AI 분류 추천에 실패했습니다.").slice(0, 500);
    if (error instanceof AiError && error.temporary && !lastAttempt) {
      await app.db.update(triageRuns).set({ status: "queued", error: message, redactions }).where(eq(triageRuns.id, run.id));
      throw error;
    }
    await app.db.transaction((tx) => finish(tx, app, run, { status: "failed", error: message, redactions }));
    return "failed" as const;
  }
}

async function finish(tx: Tx, app: App, run: Run, set: Partial<Run>) {
  await tx
    .update(triageRuns)
    .set({ ...set, finishedAt: app.now() })
    .where(eq(triageRuns.id, run.id));
}
