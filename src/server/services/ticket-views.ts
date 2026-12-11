import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { teamMembers, teams, ticketViews, users } from "../db/schema";
import { ApiError, fail, invalid } from "../http/errors";
import { text, uuid } from "../http/input";
import type { Db } from "./accounts";
import { iso } from "./paging";
import { updateTicket } from "./ticket-ops";
import { listTickets, type StaffFilters } from "./tickets";

/** 저장 보기와 일괄 팀 배정(코드·상태 정의서 17.4·17.5, API 명세 21.3·21.4). */

const NO_ID = "00000000-0000-0000-0000-000000000000";
const list = z.array(z.string().max(40)).max(20).optional();
const one = z.string().max(100).nullish();

export const viewFilters = z.strictObject({
  status: list,
  channel: list,
  type: list,
  priority: list,
  team: one,
  assignee: one,
  customer: one,
  project: one,
  cycle: one,
  age: one,
  open: z.boolean().optional(),
  sla: one,
  transfer: one,
  drafts: one,
  reopenRequested: z.boolean().optional(),
  query: z.string().max(200).nullish(),
  sort: one,
});
type Filters = z.infer<typeof viewFilters>;

export const viewInput = z.strictObject({ name: text(60), teamId: uuid.nullish(), filters: viewFilters });
export const viewPatch = z.strictObject({ expectedVersion: z.number().int().min(1), name: text(60).optional(), filters: viewFilters.optional() });

type View = typeof ticketViews.$inferSelect;

function assertStaff(actor: Actor) {
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
}

async function myTeamIds(db: Db, actor: Actor) {
  const rows = await db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, actor.userId));
  return rows.map((r) => r.id);
}

/** 저장 전에 목록과 같은 조건으로 한 번 계산해 틀린 값을 같은 오류로 거른다. */
async function checkFilters(app: App, actor: Actor, f: Filters) {
  const staff: StaffFilters = {
    open: f.open ?? false,
    type: f.type ?? [],
    priority: f.priority ?? [],
    team: f.team ?? null,
    assignee: f.assignee ?? null,
    customer: f.customer ?? null,
    project: f.project ?? null,
    cycle: f.cycle ?? null,
    age: f.age ?? null,
    createdOn: null,
    resolvedOn: null,
    drafts: f.drafts ?? null,
    reopenRequested: f.reopenRequested ?? false,
    transfer: f.transfer ?? null,
    sla: f.sla ?? null,
  };
  await listTickets(app, actor, { scope: "all", channel: f.channel ?? [], query: f.query ?? null, status: f.status ?? [], limit: 1, cursor: null, sort: f.sort ?? null, filters: staff });
}

async function canEdit(db: Db, actor: Actor, view: View) {
  if (!view.teamId) return view.ownerUserId === actor.userId;
  return actor.role === "admin" || (await myTeamIds(db, actor)).includes(view.teamId);
}

async function viewOf(db: Db, actor: Actor, view: View) {
  const [team] = view.teamId ? await db.select({ id: teams.publicId, name: teams.name }).from(teams).where(eq(teams.id, view.teamId)) : [];
  const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, view.ownerUserId));
  return {
    id: view.publicId,
    name: view.name,
    scope: view.teamId ? ("team" as const) : ("personal" as const),
    team: team ?? null,
    owner: { name: owner?.name ?? "" },
    filters: view.filters,
    version: view.version,
    canEdit: await canEdit(db, actor, view),
    updatedAt: iso(view.updatedAt),
  };
}

async function findView(db: Db, actor: Actor, publicId: string, lock = false) {
  assertStaff(actor);
  const select = db
    .select()
    .from(ticketViews)
    .where(and(eq(ticketViews.publicId, uuid.safeParse(publicId).data ?? NO_ID), eq(ticketViews.organizationId, actor.organizationId)));
  const [view] = lock ? await select.for("update") : await select;
  // 볼 수 없는 보기는 없는 것과 같다.
  if (!view) throw fail("RESOURCE_NOT_FOUND");
  if (!view.teamId && view.ownerUserId !== actor.userId) throw fail("RESOURCE_NOT_FOUND");
  if (view.teamId && actor.role !== "admin" && !(await myTeamIds(db, actor)).includes(view.teamId)) throw fail("RESOURCE_NOT_FOUND");
  return view;
}

async function nameTaken(db: Db, actor: Actor, teamId: number | null, name: string, except = 0) {
  const [row] = await db
    .select({ id: ticketViews.id })
    .from(ticketViews)
    .where(and(eq(ticketViews.name, name), teamId ? eq(ticketViews.teamId, teamId) : and(isNull(ticketViews.teamId), eq(ticketViews.ownerUserId, actor.userId))));
  return !!row && row.id !== except;
}

export async function listViews(app: App, actor: Actor) {
  assertStaff(actor);
  const mine = await myTeamIds(app.db, actor);
  const rows = await app.db
    .select()
    .from(ticketViews)
    .where(
      and(
        eq(ticketViews.organizationId, actor.organizationId),
        or(
          and(isNull(ticketViews.teamId), eq(ticketViews.ownerUserId, actor.userId)),
          actor.role === "admin" ? undefined : mine.length ? inArray(ticketViews.teamId, mine) : undefined,
          actor.role === "admin" ? sql`${ticketViews.teamId} is not null` : undefined,
        ),
      ),
    )
    .orderBy(asc(ticketViews.name));
  return Promise.all(rows.map((v) => viewOf(app.db, actor, v)));
}

export async function createView(app: App, actor: Actor, input: z.infer<typeof viewInput>) {
  assertStaff(actor);
  let teamId: number | null = null;
  if (input.teamId) {
    const [team] = await app.db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.publicId, input.teamId), eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true)));
    if (!team) throw invalid("teamId", "NOT_ALLOWED");
    if (actor.role !== "admin" && !(await myTeamIds(app.db, actor)).includes(team.id)) throw fail("ACTION_NOT_ALLOWED");
    teamId = team.id;
  }
  await checkFilters(app, actor, input.filters);
  if (await nameTaken(app.db, actor, teamId, input.name)) throw invalid("name", "DUPLICATE");
  const [view] = await app.db
    .insert(ticketViews)
    .values({ organizationId: actor.organizationId, ownerUserId: actor.userId, teamId, name: input.name, filters: input.filters })
    .returning();
  return viewOf(app.db, actor, view);
}

export async function updateView(app: App, actor: Actor, publicId: string, input: z.infer<typeof viewPatch>) {
  const view = await findView(app.db, actor, publicId);
  if (!(await canEdit(app.db, actor, view))) throw fail("ACTION_NOT_ALLOWED");
  if (view.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
  if (input.filters) await checkFilters(app, actor, input.filters);
  if (input.name !== undefined && (await nameTaken(app.db, actor, view.teamId, input.name, view.id))) throw invalid("name", "DUPLICATE");
  const [updated] = await app.db
    .update(ticketViews)
    .set({ ...(input.name !== undefined ? { name: input.name } : {}), ...(input.filters ? { filters: input.filters } : {}), version: view.version + 1, updatedAt: app.now() })
    .where(and(eq(ticketViews.id, view.id), eq(ticketViews.version, view.version)))
    .returning();
  if (!updated) throw fail("VERSION_CONFLICT");
  return viewOf(app.db, actor, updated);
}

export async function deleteView(app: App, actor: Actor, publicId: string) {
  const view = await findView(app.db, actor, publicId);
  if (!(await canEdit(app.db, actor, view))) throw fail("ACTION_NOT_ALLOWED");
  await app.db.delete(ticketViews).where(eq(ticketViews.id, view.id));
}

// ── 일괄 팀 배정 ────────────────────────────────────────────────

export const bulkInput = z.strictObject({
  teamId: uuid,
  items: z
    .array(z.strictObject({ ticketId: uuid, expectedVersion: z.number().int().min(1) }))
    .min(1)
    .max(100),
});

type Result = { ticketId: string; status: "assigned" | "unchanged" | "failed"; version?: number; error?: { code: string } };

/** 건마다 티켓 수정과 같은 권한·버전·상태 검사를 따로 한다. 한 건이 실패해도 나머지는 진행한다. */
export async function bulkTeamAssignment(app: App, actor: Actor, input: z.infer<typeof bulkInput>, requestId: string) {
  assertStaff(actor);
  if (new Set(input.items.map((i) => i.ticketId)).size !== input.items.length) throw invalid("items", "DUPLICATE");
  const [team] = await app.db
    .select({ id: teams.id, publicId: teams.publicId })
    .from(teams)
    .where(and(eq(teams.publicId, input.teamId), eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true)));
  if (!team) throw invalid("teamId", "NOT_ALLOWED");
  const results: Result[] = [];
  for (const item of input.items) {
    try {
      const detail = await updateTicket(app, actor, item.ticketId, { expectedVersion: item.expectedVersion, teamId: team.publicId }, requestId);
      results.push({ ticketId: item.ticketId, status: detail.version === item.expectedVersion ? "unchanged" : "assigned", version: detail.version });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      results.push({ ticketId: item.ticketId, status: "failed", error: { code: error.code } });
    }
  }
  const summary = { assigned: 0, unchanged: 0, failed: 0 };
  for (const r of results) summary[r.status]++;
  return { results, summary };
}
