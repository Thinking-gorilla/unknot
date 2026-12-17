import { and, desc, eq, exists, inArray, isNull, ne, sql } from "drizzle-orm";
import { ticketElapsed } from "@/lib/ticket-work";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { checkRuns, githubRepositories, githubTransfers, pullRequestLinks, tickets, users } from "../db/schema";
import { readinessOf } from "./development";
import { iso } from "./paging";
import { findProject } from "./projects";
import { ticketScope } from "./scope";
import { ticketNumber } from "./tickets";

export async function projectTickets(app: App, actor: Actor, id: string) {
  const project = await findProject(app.db, actor, id);
  const rows = await app.db.select({
    id: tickets.publicId, number: tickets.number, title: tickets.title, status: tickets.status, priority: tickets.priority,
    estimatedMinutes: tickets.estimatedMinutes, minutes: tickets.timeSpentMinutes, createdAt: tickets.createdAt, resolvedAt: tickets.resolvedAt,
    closedAt: tickets.closedAt, assignee: { id: users.publicId, name: users.name },
    closedFromResolved: sql<boolean>`case when ${tickets.status} = 'closed' then coalesce((
      select event.detail->>'from' = 'resolved' and event.detail->>'to' = 'closed'
      from ticket_events event where event.ticket_id = ${tickets.id} and event.is_public and event.kind = 'status_changed'
      order by event.occurred_at desc, event.id desc limit 1
    ), false) else false end`,
  }).from(tickets).leftJoin(users, eq(tickets.assigneeUserId, users.id))
    .where(and(eq(tickets.projectId, project.id), await ticketScope(app.db, actor))).orderBy(desc(tickets.id));
  const now = app.now();
  return { items: rows.map(({ closedFromResolved, ...row }) => {
    return { ...row, number: ticketNumber(row.number), createdAt: iso(row.createdAt), resolvedAt: iso(row.resolvedAt),
      closedAt: iso(row.closedAt), ...ticketElapsed(row, now, closedFromResolved) };
  }) };
}

export async function projectDevelopment(app: App, actor: Actor, id: string, after?: string | null) {
  const project = await findProject(app.db, actor, id);
  const rows = await app.db.select().from(tickets).where(and(eq(tickets.projectId, project.id), await ticketScope(app.db, actor),
    after && /^\d{1,10}$/.test(after) ? sql`${tickets.number} < ${Number(after)}` : undefined,
    exists(app.db.select({ id: githubTransfers.id }).from(githubTransfers).where(and(eq(githubTransfers.ticketId, tickets.id), ne(githubTransfers.status, "unlinked")))),
  )).orderBy(desc(tickets.number)).limit(26);
  const page = rows.slice(0, 25);
  if (!page.length) return { items: [], next: null };
  const transfers = await app.db.select({ transfer: githubTransfers, repository: githubRepositories.fullName }).from(githubTransfers)
    .innerJoin(githubRepositories, eq(githubRepositories.id, githubTransfers.repositoryId))
    .where(and(inArray(githubTransfers.ticketId, page.map((ticket) => ticket.id)), ne(githubTransfers.status, "unlinked")));
  const pulls = transfers.length ? await app.db.select().from(pullRequestLinks)
    .where(and(inArray(pullRequestLinks.transferId, transfers.map((row) => row.transfer.id)), isNull(pullRequestLinks.excludedAt))) : [];
  const checkRows = pulls.length ? await app.db.selectDistinctOn([checkRuns.repositoryId, checkRuns.name, checkRuns.prNumbers], {
    repositoryId: checkRuns.repositoryId, numbers: checkRuns.prNumbers, name: checkRuns.name, status: checkRuns.status, conclusion: checkRuns.conclusion,
    eventAt: checkRuns.eventAt,
  }).from(checkRuns).where(and(inArray(checkRuns.repositoryId, [...new Set(transfers.map((row) => row.transfer.repositoryId))]),
    sql`EXISTS (select 1 from jsonb_array_elements_text(${checkRuns.prNumbers}) as n(value) where n.value = any(${"{" + [...new Set(pulls.map((pull) => pull.prNumber))].join(",") + "}"}::text[]))`,
  )).orderBy(checkRuns.repositoryId, checkRuns.name, checkRuns.prNumbers, desc(checkRuns.eventAt), desc(checkRuns.id)) : [];
  return { items: await Promise.all(page.map(async (ticket) => {
    const { qa, deploy } = await readinessOf(app.db, ticket);
    return {
      id: ticket.publicId, number: ticketNumber(ticket.number), title: ticket.title, qa, deploy,
      repositories: transfers.filter((row) => row.transfer.ticketId === ticket.id).map(({ transfer, repository }) => ({
        id: transfer.publicId, name: repository, status: transfer.status, issueUrl: transfer.issueUrl, issueNumber: transfer.issueNumber,
        pulls: pulls.filter((pull) => pull.transferId === transfer.id).map((pull) => {
          const relevant = checkRows.filter((check) => check.repositoryId === transfer.repositoryId && check.numbers.includes(pull.prNumber))
            .sort((a, b) => b.eventAt.getTime() - a.eventAt.getTime());
          const checks = [...new Map(relevant.reverse().map((check) => [check.name, check])).values()]
            .map(({ name, status, conclusion }) => ({ name, status, conclusion }));
          return { number: pull.prNumber, url: pull.url, state: pull.state, checks };
        }),
      })),
    };
  })), next: rows.length > page.length ? String(page.at(-1)!.number) : null };
}

export type ProjectTickets = Awaited<ReturnType<typeof projectTickets>>;
export type ProjectDevelopment = Awaited<ReturnType<typeof projectDevelopment>>;
