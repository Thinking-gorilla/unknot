import { and, eq, exists, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { App } from "../app";
import { githubTransfers, notificationChannels, projectAutomationRuns, projects, tasks, tickets, workChannels } from "../db/schema";
import type { Db } from "./accounts";
import { readinessOf } from "./development";
import { notify } from "./notify";

const QA_READY = "project_qa_ready";
const DEPLOY_MISSING = "deployment_confirmation_missing";
const DAY_MS = 86_400_000;

function configured(db: Db, event: string) {
  const work = db.select({ id: workChannels.id }).from(workChannels).where(and(
    eq(workChannels.organizationId, tickets.organizationId), isNull(workChannels.archivedAt),
    or(isNull(workChannels.teamId), eq(workChannels.teamId, tickets.teamId)),
    or(isNull(workChannels.projectId), eq(workChannels.projectId, tickets.projectId)), sql`${event} = any(${workChannels.events})`,
  ));
  const outbound = db.select({ id: notificationChannels.id }).from(notificationChannels).where(and(
    eq(notificationChannels.organizationId, tickets.organizationId), isNull(notificationChannels.archivedAt), eq(notificationChannels.isActive, true),
    or(isNull(notificationChannels.teamId), eq(notificationChannels.teamId, tickets.teamId)),
    or(isNull(notificationChannels.projectId), eq(notificationChannels.projectId, tickets.projectId)), sql`${event} = any(${notificationChannels.events})`,
  ));
  return or(exists(work), exists(outbound));
}

export async function sweepProjectAutomation(app: App) {
  const active = and(eq(projects.isActive, true), inArray(tickets.status, ["new", "in_progress", "waiting_for_requester"]));
  const linkedChildren = (db: Db) => db.select({ id: tasks.id }).from(tasks).where(eq(tasks.parentTicketId, tickets.id));
  const pendingChildren = (db: Db) => db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentTicketId, tickets.id), sql`${tasks.status} <> 'done'`));
  const activeTransfers = app.db.select({ id: githubTransfers.id }).from(githubTransfers)
    .where(and(eq(githubTransfers.ticketId, tickets.id), eq(githubTransfers.status, "linked")));
  const candidates = await app.db.select({ id: tickets.id }).from(tickets).innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(and(active, or(
      and(configured(app.db, QA_READY), exists(linkedChildren(app.db)), notExists(pendingChildren(app.db))),
      and(configured(app.db, DEPLOY_MISSING), exists(activeTransfers)),
    )));
  let sent = 0;
  for (const candidate of candidates) {
    sent += await app.db.transaction(async (tx) => {
      const [row] = await tx.select({ ticket: tickets, qa: configured(tx, QA_READY)!, deploy: configured(tx, DEPLOY_MISSING)!,
        childrenDone: and(exists(linkedChildren(tx)), notExists(pendingChildren(tx)))!,
      }).from(tickets).innerJoin(projects, eq(projects.id, tickets.projectId))
        .where(and(active, eq(tickets.id, candidate.id))).for("update", { of: tickets });
      if (!row) return 0;
      const { ticket } = row;
      let fired = 0;
      async function send(kind: typeof QA_READY | typeof DEPLOY_MISSING, revision: string) {
        const [made] = await tx.insert(projectAutomationRuns).values({ ticketId: ticket.id, event: kind, revision }).onConflictDoNothing().returning();
        if (!made) return;
        await notify(app, tx, { kind, ticket, organizationId: ticket.organizationId, detail: {},
          userIds: kind === DEPLOY_MISSING && ticket.assigneeUserId ? [ticket.assigneeUserId] : [] });
        fired++;
      }
      if (row.qa && row.childrenDone) await send(QA_READY, String(ticket.reopenCount));
      if (row.deploy) {
        const ready = await readinessOf(tx, ticket);
        if (ready.qa && ready.latestQa && ready.missing.length && app.now().getTime() - ready.latestQa.recordedAt.getTime() >= DAY_MS) {
          await send(DEPLOY_MISSING, String(ready.latestQa.id));
        }
      }
      return fired;
    });
  }
  return sent;
}
