import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { assignmentRules, organizations, projects, teamMembers, teams, users } from "../db/schema";
import { fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import { audit } from "./audit";
import { TICKET_TYPES } from "./tickets";

export const teamInput = z.strictObject({ name: text(50) });
export const teamPatch = z.strictObject({ name: text(50).optional(), isActive: z.boolean().optional() });
export const teamMembersInput = z.strictObject({ userIds: z.array(uuid).max(200) });
export const rulesInput = z.strictObject({
  items: z
    .array(
      z.strictObject({
        projectId: uuid.nullable(),
        ticketType: z.enum(TICKET_TYPES).nullable(),
        teamId: uuid,
        assigneeId: uuid.nullable().optional(),
      }),
    )
    .max(200),
});
export const organizationSettingsInput = z.strictObject({
  name: text(100).optional(),
  timezone: text(50).optional(),
  waitingReminderDays: z.number().int().min(1).max(60).optional(),
  waitingCloseDays: z.number().int().min(2).max(90).optional(),
  reopenRequestDays: z.number().int().min(1).max(90).optional(),
});

const isUnique = (error: unknown) => (error as { code?: string; cause?: { code?: string } })?.code === "23505" || (error as { cause?: { code?: string } })?.cause?.code === "23505";

// ── 팀 (API 명세 6.3) ───────────────────────────────────────────

export async function listTeams(app: App, actor: Actor, active: string | null) {
  const rows = await app.db
    .select()
    .from(teams)
    .where(and(eq(teams.organizationId, actor.organizationId), active === null ? undefined : eq(teams.isActive, active === "true")))
    .orderBy(asc(teams.name));
  const members = rows.length
    ? await app.db
        .select({ teamId: teamMembers.teamId, id: users.publicId, name: users.name })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(inArray(teamMembers.teamId, rows.map((r) => r.id)))
        .orderBy(asc(users.name))
    : [];
  return {
    items: rows.map((team) => ({
      id: team.publicId,
      name: team.name,
      isActive: team.isActive,
      members: members.filter((m) => m.teamId === team.id).map(({ id, name }) => ({ id, name })),
    })),
  };
}

async function teamOf(app: App, actor: Actor, publicId: string) {
  const [team] = await app.db
    .select()
    .from(teams)
    .where(and(eq(teams.publicId, uuid.safeParse(publicId).data ?? "00000000-0000-0000-0000-000000000000"), eq(teams.organizationId, actor.organizationId)));
  if (!team) throw fail("RESOURCE_NOT_FOUND");
  return team;
}

export async function createTeam(app: App, actor: Actor, input: z.infer<typeof teamInput>, requestId: string) {
  try {
    const team = await app.db.transaction(async (tx) => {
      const [row] = await tx.insert(teams).values({ organizationId: actor.organizationId, name: input.name }).returning();
      await audit(tx, { actor, requestId }, { action: "team.created", targetType: "team", targetId: row.publicId, after: input });
      return row;
    });
    return { id: team.publicId, name: team.name, isActive: team.isActive, members: [] };
  } catch (error) {
    if (isUnique(error)) throw invalid("name", "DUPLICATE");
    throw error;
  }
}

export async function updateTeam(app: App, actor: Actor, publicId: string, input: z.infer<typeof teamPatch>, requestId: string) {
  const team = await teamOf(app, actor, publicId);
  try {
    await app.db.transaction(async (tx) => {
      await tx.update(teams).set(input).where(eq(teams.id, team.id));
      await audit(tx, { actor, requestId }, { action: "team.updated", targetType: "team", targetId: team.publicId, before: { name: team.name, isActive: team.isActive }, after: input });
    });
  } catch (error) {
    if (isUnique(error)) throw invalid("name", "DUPLICATE");
    throw error;
  }
  return (await listTeams(app, actor, null)).items.find((t) => t.id === team.publicId)!;
}

export async function setTeamMembers(app: App, actor: Actor, publicId: string, input: z.infer<typeof teamMembersInput>, requestId: string) {
  const team = await teamOf(app, actor, publicId);
  const ids = [...new Set(input.userIds)];
  const rows = ids.length
    ? await app.db
        .select()
        .from(users)
        .where(and(inArray(users.publicId, ids), eq(users.organizationId, actor.organizationId), inArray(users.role, ["admin", "agent"]), eq(users.isServiceAccount, false)))
    : [];
  if (rows.length !== ids.length) throw invalid("userIds", "NOT_ALLOWED");
  await app.db.transaction(async (tx) => {
    await tx.delete(teamMembers).where(eq(teamMembers.teamId, team.id));
    if (rows.length) {
      await tx.insert(teamMembers).values(rows.map((u) => ({ organizationId: actor.organizationId, teamId: team.id, userId: u.id, addedBy: actor.userId })));
    }
    await audit(tx, { actor, requestId }, { action: "team.members_set", targetType: "team", targetId: team.publicId, after: { userIds: ids } });
  });

  return (await listTeams(app, actor, null)).items.find((t) => t.id === team.publicId)!;
}

// ── 기본 배정 규칙 (API 명세 13.11) ─────────────────────────────

export async function listRules(app: App, actor: Actor) {
  const rows = await app.db
    .select({ rule: assignmentRules, project: { id: projects.publicId, name: projects.name }, team: { id: teams.publicId, name: teams.name, isActive: teams.isActive }, assignee: { id: users.publicId, name: users.name } })
    .from(assignmentRules)
    .innerJoin(teams, eq(teams.id, assignmentRules.teamId))
    .leftJoin(projects, eq(projects.id, assignmentRules.projectId))
    .leftJoin(users, eq(users.id, assignmentRules.assigneeUserId))
    .where(eq(assignmentRules.organizationId, actor.organizationId))
    .orderBy(asc(assignmentRules.id));
  return {
    items: rows.map(({ rule, project, team, assignee }) => ({
      id: rule.publicId,
      project: project?.id ? project : null,
      ticketType: rule.ticketType,
      team,
      assignee: assignee?.id ? assignee : null,
    })),
  };
}

export async function setRules(app: App, actor: Actor, input: z.infer<typeof rulesInput>, requestId: string) {
  const seen = new Set<string>();
  const values: (typeof assignmentRules.$inferInsert)[] = [];
  for (const [index, item] of input.items.entries()) {
    const key = `${item.projectId ?? ""}:${item.ticketType ?? ""}`;
    if (seen.has(key)) throw invalid(`items.${index}`, "DUPLICATE");
    seen.add(key);
    const [team] = await app.db.select().from(teams).where(and(eq(teams.publicId, item.teamId), eq(teams.organizationId, actor.organizationId)));
    if (!team) throw invalid(`items.${index}.teamId`, "NOT_ALLOWED");
    let projectId: number | null = null;
    if (item.projectId) {
      const [project] = await app.db.select().from(projects).where(and(eq(projects.publicId, item.projectId), eq(projects.organizationId, actor.organizationId)));
      if (!project) throw invalid(`items.${index}.projectId`, "NOT_ALLOWED");
      projectId = project.id;
    }
    let assigneeUserId: number | null = null;
    if (item.assigneeId) {
      const [member] = await app.db
        .select({ id: users.id })
        .from(users)
        .innerJoin(teamMembers, and(eq(teamMembers.userId, users.id), eq(teamMembers.teamId, team.id)))
        .where(eq(users.publicId, item.assigneeId));
      if (!member) throw invalid(`items.${index}.assigneeId`, "NOT_ALLOWED");
      assigneeUserId = member.id;
    }
    values.push({ organizationId: actor.organizationId, projectId, ticketType: item.ticketType, teamId: team.id, assigneeUserId });
  }
  await app.db.transaction(async (tx) => {
    // 규칙 표는 전체를 한 번에 바꾼다. 지운 행은 변경 이력에 남는다.
    const before = await listRules(app, actor);
    await tx.delete(assignmentRules).where(eq(assignmentRules.organizationId, actor.organizationId));
    if (values.length) await tx.insert(assignmentRules).values(values);
    await audit(tx, { actor, requestId }, { action: "assignment_rules.set", targetType: "assignment_rule", before: before.items, after: input.items });
  });
  return listRules(app, actor);
}

// ── 조직 운영 설정 (API 명세 13.11) ─────────────────────────────

export function organizationView(row: typeof organizations.$inferSelect) {
  return {
    name: row.name,
    timezone: row.timezone,
    waitingReminderDays: row.waitingReminderDays,
    waitingCloseDays: row.waitingCloseDays,
    reopenRequestDays: row.reopenRequestDays,
  };
}

export async function updateOrganizationSettings(app: App, actor: Actor, input: z.infer<typeof organizationSettingsInput>, requestId: string) {
  if (input.timezone) {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: input.timezone });
    } catch {
      throw invalid("timezone", "NOT_ALLOWED");
    }
  }
  return app.db.transaction(async (tx) => {
    const [row] = await tx.select().from(organizations).where(eq(organizations.id, actor.organizationId)).for("update");
    const next = { ...organizationView(row), ...input };
    if (next.waitingCloseDays <= next.waitingReminderDays) throw invalid("waitingCloseDays", "NOT_ALLOWED");
    const changed = Object.fromEntries(Object.entries(input).filter(([k, v]) => (row as Record<string, unknown>)[k] !== v));
    if (Object.keys(changed).length) {
      await tx.update(organizations).set(changed).where(eq(organizations.id, row.id));
      await audit(tx, { actor, requestId }, {
        action: "organization.updated",
        targetType: "organization",
        targetId: row.publicId,
        before: Object.fromEntries(Object.keys(changed).map((k) => [k, (row as Record<string, unknown>)[k]])),
        after: changed,
      });
    }
    return next;
  });
}


