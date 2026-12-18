import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { OPS_AUTOMATION_TRIGGERS } from "@/lib/ops-automation";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { opsAutomationRules, opsAutomationRuns, projects, tickets, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { audit } from "./audit";
import { canSee, notify } from "./notify";
import { ticketNumber } from "./tickets";

const ruleShape = {
  name: text(80),
  trigger: z.enum(OPS_AUTOMATION_TRIGGERS),
  projectId: uuid.nullable(),
  recipientId: uuid,
  isActive: z.boolean(),
};
export const newAutomationRule = z.strictObject(ruleShape);
export const automationRulePatch = z.strictObject({ ...ruleShape, expectedVersion: z.number().int().min(1) });

export async function listOpsAutomation(app: App, actor: Actor) {
  const scope = eq(opsAutomationRules.organizationId, actor.organizationId);
  const rules = await app.db.select({
    id: opsAutomationRules.publicId, name: opsAutomationRules.name, trigger: opsAutomationRules.trigger,
    active: opsAutomationRules.isActive, version: opsAutomationRules.version,
    recipientId: users.publicId, recipientName: users.name, projectId: projects.publicId, projectName: projects.name,
  }).from(opsAutomationRules).innerJoin(users, eq(users.id, opsAutomationRules.recipientId))
    .leftJoin(projects, eq(projects.id, opsAutomationRules.projectId)).where(scope).orderBy(asc(opsAutomationRules.id));
  const runs = await app.db.select({
    ruleId: opsAutomationRules.publicId, ruleName: opsAutomationRules.name, ticketId: tickets.publicId,
    number: tickets.number, revision: opsAutomationRuns.revision, status: opsAutomationRuns.status,
    reason: opsAutomationRuns.reason, occurredAt: opsAutomationRuns.occurredAt,
  }).from(opsAutomationRuns).innerJoin(opsAutomationRules, eq(opsAutomationRules.id, opsAutomationRuns.ruleId))
    .innerJoin(tickets, eq(tickets.id, opsAutomationRuns.ticketId))
    .where(and(scope, eq(tickets.organizationId, actor.organizationId)))
    .orderBy(desc(opsAutomationRuns.occurredAt), desc(opsAutomationRuns.ticketId)).limit(30);
  return { rules, runs: runs.map((run) => ({ ...run, number: ticketNumber(run.number) })) };
}

export async function saveOpsAutomation(app: App, actor: Actor, input: z.infer<typeof newAutomationRule>,
  requestId: string, ref?: { id: string; expectedVersion: number }) {
  if (actor.role !== "admin") throw fail("ACTION_NOT_ALLOWED");
  return app.db.transaction(async (tx) => {
    const ruleId = ref ? uuid.safeParse(ref.id).data : undefined;
    const [existing] = ruleId ? await tx.select().from(opsAutomationRules)
      .where(and(eq(opsAutomationRules.publicId, ruleId), eq(opsAutomationRules.organizationId, actor.organizationId))).for("update") : [];
    if (ref && !existing) throw fail("RESOURCE_NOT_FOUND");
    if (ref && existing.version !== ref.expectedVersion) throw fail("VERSION_CONFLICT");
    const [recipient] = await tx.select().from(users).where(and(eq(users.publicId, input.recipientId), eq(users.organizationId, actor.organizationId)));
    const eligible = recipient?.status === "active" && !recipient.isServiceAccount && (recipient.role === "admin" || recipient.role === "agent");
    if (!recipient || (!eligible && (input.isActive || existing?.recipientId !== recipient.id))) throw invalid("recipientId", "NOT_ALLOWED");
    const [project] = input.projectId ? await tx.select({ id: projects.id, active: projects.isActive }).from(projects)
      .where(and(eq(projects.publicId, input.projectId), eq(projects.organizationId, actor.organizationId))) : [];
    if (input.projectId && (!project || (!project.active && (input.isActive || existing?.projectId !== project.id)))) throw invalid("projectId", "NOT_ALLOWED");

    const fields = { projectId: project?.id ?? null, recipientId: recipient.id, name: input.name, trigger: input.trigger, isActive: input.isActive };
    const [saved] = existing
      ? await tx.update(opsAutomationRules).set({ ...fields, version: existing.version + 1 }).where(eq(opsAutomationRules.id, existing.id)).returning()
      : await tx.insert(opsAutomationRules).values({ ...fields, organizationId: actor.organizationId }).returning();
    await audit(tx, { actor, requestId }, { action: existing ? "ops_automation.updated" : "ops_automation.created",
      targetType: "organization", targetId: saved.publicId, after: { name: saved.name, trigger: saved.trigger, isActive: saved.isActive } });
    return { id: saved.publicId, version: saved.version };
  });
}

type Rule = typeof opsAutomationRules.$inferSelect;

const revisionOf = (rule: Rule) => sql<string>`${rule.trigger}::text || ':' || ${tickets.reopenCount}::text || ':' || ${rule.recipientId}::text`;

function matches(rule: Rule, now: Date) {
  const trigger = rule.trigger === "sla_unassigned" ? sql`
    tickets.assignee_user_id IS NULL AND EXISTS (SELECT 1 FROM ticket_deadlines d
      WHERE d.ticket_id = tickets.id AND d.warn_at <= ${now} AND d.due_at > ${now} AND d.met_at IS NULL AND d.paused_at IS NULL)`
    : sql`
    tickets.project_id IS NOT NULL
    AND (tickets.task_id IS NOT NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.parent_ticket_id = tickets.id))
    AND NOT EXISTS (SELECT 1 FROM tasks t WHERE (t.id = tickets.task_id OR t.parent_ticket_id = tickets.id) AND t.status <> 'done')
    AND NOT EXISTS (SELECT 1 FROM qa_results q WHERE q.ticket_id = tickets.id AND q.change_set_version = tickets.change_set_version AND q.result = 'passed')
    AND NOT EXISTS (SELECT 1 FROM ticket_relations r WHERE r.ticket_id = tickets.id AND r.kind = 'duplicate')`;
  const activeProject = rule.projectId || rule.trigger === "ready_for_qa"
    ? sql`exists (select 1 from projects where projects.id = tickets.project_id and projects.is_active)`
    : undefined;
  return and(eq(tickets.organizationId, rule.organizationId), rule.projectId ? eq(tickets.projectId, rule.projectId) : undefined,
    inArray(tickets.status, ["new", "in_progress", "waiting_for_requester"]), activeProject, trigger);
}

export async function sweepOpsAutomation(app: App) {
  const rules = await app.db.select().from(opsAutomationRules).where(eq(opsAutomationRules.isActive, true));
  const totals = { sent: 0, skipped: 0, failed: 0 };
  for (const rule of rules) {
    const now = app.now();
    const retryBefore = new Date(now.getTime() - 15 * 60_000);
    const revision = revisionOf(rule);
    const candidates = await app.db.select({ ticketId: tickets.id, revision }).from(tickets)
      .where(and(matches(rule, now), sql`not exists (select 1 from ${opsAutomationRuns} where
        ${opsAutomationRuns.ruleId} = ${rule.id} and ${opsAutomationRuns.ticketId} = ${tickets.id} and ${opsAutomationRuns.revision} = ${revision}
        and (${opsAutomationRuns.status} <> 'failed' or ${opsAutomationRuns.occurredAt} > ${retryBefore}))`))
      .orderBy(asc(tickets.id)).limit(100);
    for (const candidate of candidates) {
      const key = { ruleId: rule.id, ...candidate };
      try {
        const outcome = await app.db.transaction(async (tx) => {
          const [active] = await tx.select({ id: opsAutomationRules.id }).from(opsAutomationRules)
            .where(and(eq(opsAutomationRules.id, rule.id), eq(opsAutomationRules.version, rule.version), eq(opsAutomationRules.isActive, true))).for("share");
          if (!active) return;
          const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.id, candidate.ticketId), matches(rule, app.now()),
            eq(revision, candidate.revision))).for("update");
          if (!ticket) return;
          const [user] = await tx.select().from(users).where(and(eq(users.id, rule.recipientId), eq(users.organizationId, rule.organizationId),
            eq(users.status, "active"), eq(users.isServiceAccount, false), inArray(users.role, ["admin", "agent"]))).for("share");
          const deliver = user && await canSee(tx, user, ticket.id);
          const status = deliver ? "sent" : "skipped";
          const values = { status, reason: deliver ? null : "받는 직원이 비활성이거나 티켓을 열람할 수 없습니다.", occurredAt: now } as const;
          const [claim] = await tx.insert(opsAutomationRuns).values({ ...key, ...values })
            .onConflictDoUpdate({ target: [opsAutomationRuns.ruleId, opsAutomationRuns.ticketId, opsAutomationRuns.revision], set: values,
              setWhere: and(eq(opsAutomationRuns.status, "failed"), sql`${opsAutomationRuns.occurredAt} <= ${retryBefore}`) }).returning();
          if (!claim) return;
          if (deliver) await notify(app, tx, { kind: rule.trigger === "sla_unassigned" ? "sla_warning" : "project_qa_ready",
            organizationId: rule.organizationId, ticket, userIds: [user.id], detail: { automation: rule.name }, dispatch: false });
          return status;
        });
        if (outcome) totals[outcome]++;
      } catch (error) {
        console.error("[worker] ops automation failed", { ruleId: rule.publicId, ticketId: candidate.ticketId, error });
        const failure = { status: "failed", reason: "알림을 기록하는 데 실패했습니다. 조건에 맞으면 다시 시도합니다.", occurredAt: now } as const;
        await app.db.insert(opsAutomationRuns).values({ ...key, ...failure })
          .onConflictDoUpdate({ target: [opsAutomationRuns.ruleId, opsAutomationRuns.ticketId, opsAutomationRuns.revision], set: failure,
            setWhere: eq(opsAutomationRuns.status, "failed") });
        totals.failed++;
      }
    }
  }
  return totals;
}
