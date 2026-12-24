import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import {
  cycleReleases,
  cycles,
  deploymentRecords,
  githubRepositories,
  githubTransfers,
  projectMembers,
  projectRepositories,
  projects,
  requestKeys,
  stageConfirmations,
  taskIssueLinks,
  tasks,
  tickets,
  users,
  type TaskStatus,
} from "../db/schema";
import { fail, invalid } from "../http/errors";
import { optionalText, text, uuid } from "../http/input";
import type { Db, Tx } from "./accounts";
import { audit } from "./audit";
import { isUniqueViolation } from "./db-errors";
import { notify } from "./notify";
import { iso } from "./paging";
import { projectScope, ticketScope } from "./scope";
import { requestHashOf, ticketNumber } from "./tickets";
import { activeLinks, canWriteProject, codeTicketsOfCycles, labelsOf, projectRepositoryView } from "./development";
import { clearOwners, findProject, linkViews } from "./project-repositories";
import { enqueueProjectItem, recordView } from "./deployments";
import { afterCursor, cursorTime, pageOf } from "./paging";
import { completionGaps, sourceInput, workInput } from "@/lib/task-work";
import { addSource, recordWork, taskWork, workHistory } from "./task-work";
import { assertTaskEditable, taskIssueSummaries } from "./task-issues";

type Project = typeof projects.$inferSelect;
type Cycle = typeof cycles.$inferSelect;
type Task = typeof tasks.$inferSelect;

export const TASK_STATUSES = ["todo", "in_progress", "done"] as const;
export const CYCLE_STAGES = ["planning", "development", "qa", "release", "notice", "done"] as const;
export type CycleStage = (typeof CYCLE_STAGES)[number];

const date = z.iso.date();
const nullableDate = date.nullable().optional();

export const projectInput = z.strictObject({
  name: text(100),
  description: optionalText(2000),
  goal: optionalText(500),
  targetDate: nullableDate,
});
export const projectPatch = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(100).optional(),
  description: optionalText(2000),
  goal: optionalText(500),
  targetDate: nullableDate,
  qaDate: nullableDate,
  releaseDate: nullableDate,
  isActive: z.boolean().optional(),
});
const memberList = z.array(z.strictObject({ userId: uuid, role: z.enum(["owner", "member"]) })).max(100);
export const membersInput = z.strictObject({ members: memberList, expectedMembers: memberList.optional() });
const taskShape = {
  title: text(200),
  description: optionalText(5000),
  assigneeId: uuid.nullable().optional(),
  startDate: nullableDate,
  dueDate: nullableDate,
  status: z.enum(TASK_STATUSES).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  cycleId: uuid.nullable().optional(),
  parentTicketId: uuid.nullable().optional(),
  predecessorId: uuid.nullable().optional(),
};
export const taskInput = z.strictObject({ ...taskShape, sources: z.array(sourceInput).max(50).optional() });
export const taskPatch = z.strictObject({ expectedVersion: z.number().int().min(1), ...taskShape, title: text(200).optional(), work: workInput.optional() });
export const reasonInput = z.strictObject({ reason: text(500) });
export const confirmationInput = z.strictObject({ stage: z.enum(["qa", "release", "notice"]), reason: text(500) });

const NO_ID = "00000000-0000-0000-0000-000000000000";

function assertStaff(actor: Actor) {
  // 고객 쪽에는 프로젝트가 있다는 것도 알리지 않는다(API 명세 13.7).
  if (!isStaff(actor.role)) throw fail("RESOURCE_NOT_FOUND");
}

export { findProject } from "./project-repositories";

async function isProjectOwner(db: Db, actor: Actor, projectId: number) {
  if (actor.role === "admin") return true;
  const [row] = await db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, actor.userId), eq(projectMembers.role, "owner")));
  return !!row;
}

async function assertWriter(db: Db, actor: Actor, projectId: number) {
  if (!(await canWriteProject(db, actor, projectId))) throw fail("ACTION_NOT_ALLOWED");
}

/** 새 프로젝트에 첫 주기와 담당자를 둔다. 관리 화면에서 만든 프로젝트도 이 함수를 지난다. */
export async function initProject(tx: Tx, project: Project, actor: Actor) {
  await tx.insert(cycles).values({ projectId: project.id, number: 1 });
  if (isStaff(actor.role) && !actor.isServiceAccount) {
    await tx.insert(projectMembers).values({ projectId: project.id, userId: actor.userId, role: "owner", addedBy: actor.userId });
  }
}

async function openCycle(db: Db, projectId: number) {
  const [cycle] = await db.select().from(cycles).where(and(eq(cycles.projectId, projectId), eq(cycles.status, "open")));
  return cycle ?? null;
}

// ── 주기 단계 ───────────────────────────────────────────────────

type StageData = {
  tasks: { total: number; done: number };
  tickets: { total: number; closed: number };
  confirmations: (typeof stageConfirmations.$inferSelect)[];
  code: { total: number; qaPassed: number; deployed: number };
  hasRepos: boolean;
  designations: { release: typeof cycleReleases.$inferSelect; record: typeof deploymentRecords.$inferSelect; setter: string }[];
  /** 주기의 대상 저장소: 주기 작업의 연결 이슈 저장소와 주기 티켓의 연결 이관 저장소(코드·상태 정의서 19.5). */
  targetIds: number[];
};

/** 주기 단계 계산에 쓰는 근거를 여러 주기에 대해 한꺼번에 읽는다. 주기 수와 상관없이 쿼리 수가 일정하다. */
async function stageInputs(db: Db, list: Cycle[]) {
  const out = new Map<number, StageData>();
  if (!list.length) return out;
  const ids = list.map((cycle) => cycle.id);
  const taskCounts = await db
    .select({ cycleId: tasks.cycleId, total: sql<number>`count(*)::int`, done: sql<number>`count(*) filter (where ${tasks.status} = 'done')::int` })
    .from(tasks)
    .where(inArray(tasks.cycleId, ids))
    .groupBy(tasks.cycleId);
  const ticketCounts = await db
    .select({ cycleId: tickets.cycleId, total: sql<number>`count(*)::int`, closed: sql<number>`count(*) filter (where ${tickets.status} = 'closed')::int` })
    .from(tickets)
    .where(inArray(tickets.cycleId, ids))
    .groupBy(tickets.cycleId);
  const confirmations = await db.select().from(stageConfirmations).where(inArray(stageConfirmations.cycleId, ids));
  // 코드 변경 티켓: GitHub 이슈가 연결된 티켓. QA·운영 반영은 티켓마다의 확인 기록이 근거다(코드·상태 정의서 11.4).
  const code = await codeTicketsOfCycles(db, ids);
  // 운영 반영 근거(F-24, 코드·상태 정의서 19.5). 저장소가 연결된 프로젝트는 저장소마다 지정한 배포가 근거다.
  const withRepos = await db
    .selectDistinct({ projectId: projectRepositories.projectId })
    .from(projectRepositories)
    .where(and(inArray(projectRepositories.projectId, [...new Set(list.map((cycle) => cycle.projectId))]), isNull(projectRepositories.removedAt)));
  const designations = await db
    .select({ release: cycleReleases, record: deploymentRecords, setter: users.name })
    .from(cycleReleases)
    .innerJoin(deploymentRecords, eq(deploymentRecords.id, cycleReleases.deploymentRecordId))
    .innerJoin(users, eq(users.id, cycleReleases.setBy))
    .where(inArray(cycleReleases.cycleId, ids));
  const fromTasks = await db
    .selectDistinct({ cycleId: tasks.cycleId, id: taskIssueLinks.repositoryId })
    .from(taskIssueLinks)
    .innerJoin(tasks, eq(tasks.id, taskIssueLinks.taskId))
    .where(and(inArray(tasks.cycleId, ids), eq(taskIssueLinks.status, "linked")));
  const fromTickets = await db
    .selectDistinct({ cycleId: tickets.cycleId, id: githubTransfers.repositoryId })
    .from(githubTransfers)
    .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
    .where(and(inArray(tickets.cycleId, ids), eq(githubTransfers.status, "linked")));
  for (const cycle of list) {
    const taskCount = taskCounts.find((row) => row.cycleId === cycle.id);
    const ticketCount = ticketCounts.find((row) => row.cycleId === cycle.id);
    out.set(cycle.id, {
      tasks: { total: taskCount?.total ?? 0, done: taskCount?.done ?? 0 },
      tickets: { total: ticketCount?.total ?? 0, closed: ticketCount?.closed ?? 0 },
      confirmations: confirmations.filter((row) => row.cycleId === cycle.id),
      code: code.get(cycle.id)!,
      hasRepos: withRepos.some((row) => row.projectId === cycle.projectId),
      designations: designations.filter((row) => row.release.cycleId === cycle.id),
      targetIds: [...new Set([...fromTasks, ...fromTickets].filter((row) => row.cycleId === cycle.id).map((row) => row.id))],
    });
  }
  return out;
}

/** 읽어 둔 근거로 단계를 정한다. 목록(여러 주기)과 상세(주기 하나)가 같은 규칙을 쓴다. */
function stageFrom(cycle: Cycle, data: StageData) {
  const confirmed = (stage: string) => data.confirmations.find((c) => c.stage === stage);
  const codeTickets = data.code.total;
  const valid = (repositoryId: number) => data.designations.some((d) => d.release.repositoryId === repositoryId && !d.record.rolledBackAt);
  const anyInvalid = data.designations.some((d) => !!d.record.rolledBackAt);
  const releaseValid = !anyInvalid && (data.targetIds.length ? data.targetIds.every(valid) : data.designations.length > 0);
  const releaseMet = data.hasRepos ? releaseValid : !!confirmed("release");
  let stage: CycleStage;
  if (!cycle.scopeConfirmedAt) stage = "planning";
  else if (data.tasks.total === 0 || data.tasks.done < data.tasks.total) stage = "development";
  else if (codeTickets > 0 ? data.code.qaPassed < codeTickets : !confirmed("qa")) stage = "qa";
  else if (codeTickets > 0 ? data.code.deployed < codeTickets : !releaseMet) stage = "release";
  else if (data.tickets.total > 0 ? data.tickets.closed < data.tickets.total : !confirmed("notice")) stage = "notice";
  else stage = "done";
  // 근거 기록으로 넘길 수 있는 단계인지(자동 근거가 있을 수 없을 때만).
  const confirmable =
    cycle.status === "open" &&
    ((stage === "qa" && codeTickets === 0) || (stage === "release" && codeTickets === 0 && !data.hasRepos) || (stage === "notice" && data.tickets.total === 0))
      ? stage
      : null;
  return { stage, confirmable };
}

/**
 * 주기 단계를 계산한다(API 명세 13.8). 저장하지 않고 매번 다시 계산하므로 재오픈·작업 되돌림이 생기면
 * 가장 이른 미충족 단계로 돌아간다.
 */
export async function stageOf(db: Db, cycle: Cycle) {
  const data = (await stageInputs(db, [cycle])).get(cycle.id)!;
  const { stage, confirmable } = stageFrom(cycle, data);
  const { designations, targetIds } = data;
  const links = await activeLinks(db, cycle.projectId);
  const labels = await labelsOf(db, cycle.projectId, [...targetIds, ...designations.map((d) => d.release.repositoryId)]);
  const checks = {
    scopeConfirmed: !!cycle.scopeConfirmedAt,
    tasks: data.tasks,
    codeTickets: data.code.total,
    codeQaPassed: data.code.qaPassed,
    codeDeployed: data.code.deployed,
    tickets: data.tickets,
    confirmations: data.confirmations.map((c) => ({ stage: c.stage, reason: c.reason, confirmedAt: iso(c.confirmedAt) })),
  };
  const repoOf = (id: number) => {
    const r = labels.get(id)!;
    return { id: r.id, label: r.label, fullName: r.fullName };
  };
  const releases = designations.map((d) => ({
    repository: repoOf(d.release.repositoryId),
    deployment: recordView(d.record),
    setBy: { name: d.setter },
    setAt: iso(d.release.setAt),
    valid: !d.record.rolledBackAt,
  }));
  const defaultRepo = links.find((l) => l.link.isDefault)?.repo.id;
  const release = releases.find((_, i) => designations[i].release.repositoryId === defaultRepo) ?? null;
  return { stage, confirmable, checks, release, releases, releaseTargets: targetIds.map(repoOf) };
}

async function cycleView(db: Db, cycle: Cycle | null) {
  if (!cycle) return null;
  const computed = await stageOf(db, cycle);
  return {
    id: cycle.publicId,
    number: cycle.number,
    status: cycle.status,
    startedAt: iso(cycle.startedAt),
    completedAt: iso(cycle.completedAt),
    scopeConfirmedAt: iso(cycle.scopeConfirmedAt),
    scopeReason: cycle.scopeReason,
    ...computed,
  };
}

// ── 프로젝트 ────────────────────────────────────────────────────

/** 내가 구성원인 프로젝트만. 관리자는 모든 프로젝트를 볼 수 있어, 개인 모드에서 따로 좁힌다. */
const joined = (actor: Actor) => sql`exists (select 1 from ${projectMembers} where ${projectMembers.projectId} = ${projects.id} and ${projectMembers.userId} = ${actor.userId})`;

export async function listActiveProjectLinks(app: App, actor: Actor, mine = false) {
  assertStaff(actor);
  return app.db.select({ id: projects.publicId, name: projects.name })
    .from(projects)
    .where(and(projectScope(actor), mine ? joined(actor) : undefined, eq(projects.isActive, true)))
    .orderBy(asc(projects.name), asc(projects.id));
}

export async function listProjects(app: App, actor: Actor, active: string | null, mine = false) {
  assertStaff(actor);
  const visibleTickets = await ticketScope(app.db, actor);
  const rows = await app.db
    .select({
      project: projects,
      owner: sql<string | null>`(select u.name from ${projectMembers} pm join ${users} u on u.id = pm.user_id where pm.project_id = ${projects.id} and pm.role = 'owner' order by pm.added_at limit 1)`,
      openTickets: sql<number>`(select count(*)::int from ${tickets} where ${tickets.projectId} = ${projects.id} and ${visibleTickets} and ${tickets.status} not in ('resolved', 'closed'))`,
      openTasks: sql<number>`(select count(*)::int from ${tasks} k where k.project_id = ${projects.id} and k.status <> 'done')`,
      repositoryCount: sql<number>`(select count(*)::int from ${projectRepositories} r where r.project_id = ${projects.id} and r.removed_at is null)`,
    })
    .from(projects)
    .where(and(projectScope(actor), mine ? joined(actor) : undefined, active === null ? undefined : eq(projects.isActive, active === "true")))
    .orderBy(desc(projects.isActive), asc(projects.name));
  // 열린 주기와 단계 근거를 프로젝트 수와 상관없는 쿼리 수로 한꺼번에 읽는다.
  const openCycles = rows.length
    ? await app.db.select().from(cycles).where(and(inArray(cycles.projectId, rows.map(({ project }) => project.id)), eq(cycles.status, "open")))
    : [];
  const inputs = await stageInputs(app.db, openCycles);
  const items = rows.map(({ project, owner, openTickets, openTasks, repositoryCount }) => {
    const cycle = openCycles.find((row) => row.projectId === project.id);
    return {
      id: project.publicId,
      name: project.name,
      isActive: project.isActive,
      goal: project.goal,
      targetDate: project.targetDate,
      owner: owner ? { name: owner } : null,
      openTickets,
      openTasks,
      repositoryCount,
      currentCycle: cycle ? { id: cycle.publicId, number: cycle.number, stage: stageFrom(cycle, inputs.get(cycle.id)!).stage } : null,
    };
  });
  return { items };
}

/** 위의 조회와 저장 사이에 같은 이름이 먼저 들어오면 유일 인덱스(projects_org_name_key)가 막는다. 그 오류를 같은 응답으로 바꾼다. */
export function duplicateName(error: unknown): never {
  if (isUniqueViolation(error, "projects_org_name_key")) throw invalid("name", "DUPLICATE");
  throw error;
}

export async function createProject(app: App, actor: Actor, input: z.infer<typeof projectInput>, requestId: string) {
  assertStaff(actor);
  const [same] = await app.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.organizationId, actor.organizationId), eq(projects.name, input.name), eq(projects.isActive, true)));
  if (same) throw invalid("name", "DUPLICATE");
  const id = await app.db
    .transaction(async (tx) => {
      const [row] = await tx
        .insert(projects)
        .values({ organizationId: actor.organizationId, name: input.name, description: input.description ?? null, goal: input.goal ?? null, targetDate: input.targetDate ?? null })
        .returning();
      await initProject(tx, row, actor);
      await audit(tx, { actor, requestId }, { action: "project.created", targetType: "project", targetId: row.publicId, after: { name: row.name } });
      return row.publicId;
    })
    .catch(duplicateName);
  return getProject(app, actor, id);
}

export async function getProject(app: App, actor: Actor, publicId: string) {
  const project = await findProject(app.db, actor, publicId);
  const members = await app.db
    .select({ id: users.publicId, name: users.name, role: projectMembers.role })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, project.id))
    .orderBy(asc(projectMembers.role), asc(users.name));
  const cycle = await openCycle(app.db, project.id);
  const taskCounts = await app.db
    .select({ status: tasks.status, count: sql<number>`count(*)::int` })
    .from(tasks)
    .where(eq(tasks.projectId, project.id))
    .groupBy(tasks.status);
  const [ticketCounts] = await app.db
    .select({
      open: sql<number>`count(*) filter (where ${tickets.status} not in ('resolved', 'closed'))::int`,
      backlog: sql<number>`count(*) filter (where ${tickets.cycleId} is null and ${tickets.status} not in ('resolved', 'closed'))::int`,
    })
    .from(tickets)
    .where(and(eq(tickets.projectId, project.id), await ticketScope(app.db, actor)));
  const [backlogTasks] = await app.db
    .select({ count: sql<number>`count(*)::int` })
    .from(tasks)
    .where(and(eq(tasks.projectId, project.id), isNull(tasks.cycleId), ne(tasks.status, "done")));
  const pastCycles = await app.db
    .select({ id: cycles.publicId, number: cycles.number, completedAt: cycles.completedAt })
    .from(cycles)
    .where(and(eq(cycles.projectId, project.id), eq(cycles.status, "completed")))
    .orderBy(desc(cycles.number))
    .limit(20);
  return {
    id: project.publicId,
    name: project.name,
    description: project.description,
    goal: project.goal,
    targetDate: project.targetDate,
    qaDate: project.qaDate,
    releaseDate: project.releaseDate,
    isActive: project.isActive,
    version: project.version,
    members,
    repositories: await linkViews(app, actor, project),
    /** 기본 저장소(호환용, API 명세 23.4). */
    repository: await projectRepositoryView(app.db, (await activeLinks(app.db, project.id)).find((l) => l.link.isDefault)?.repo.id ?? null),
    githubProjectId: project.githubProjectId,
    canWrite: await canWriteProject(app.db, actor, project.id),
    canManage: await isProjectOwner(app.db, actor, project.id),
    cycle: await cycleView(app.db, cycle),
    pastCycles: pastCycles.map((c) => ({ id: c.id, number: c.number, completedAt: iso(c.completedAt) })),
    counts: {
      tasks: Object.fromEntries(TASK_STATUSES.map((s) => [s, taskCounts.find((c) => c.status === s)?.count ?? 0])),
      openTickets: ticketCounts.open,
      backlogTickets: ticketCounts.backlog,
      backlogTasks: backlogTasks.count,
    },
    createdAt: iso(project.createdAt),
    updatedAt: iso(project.updatedAt),
  };
}

export async function updateProject(app: App, actor: Actor, publicId: string, input: z.infer<typeof projectPatch>, requestId: string) {
  await app.db
    .transaction(async (tx) => {
      const project = await findProject(tx, actor, publicId, true);
      if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
      if (project.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
      const { expectedVersion, ...change } = input;
      void expectedVersion;
      const name = change.name ?? project.name;
      if ((change.isActive ?? project.isActive) && (change.name !== undefined || change.isActive)) {
        const [same] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.organizationId, actor.organizationId), eq(projects.name, name), eq(projects.isActive, true), ne(projects.id, project.id)));
        if (same) throw invalid("name", "DUPLICATE");
      }
      await tx
        .update(projects)
        .set({ ...change, version: project.version + 1, updatedAt: app.now() })
        .where(eq(projects.id, project.id));
      await audit(tx, { actor, requestId }, { action: "project.updated", targetType: "project", targetId: project.publicId, after: change });
    })
    .catch(duplicateName);
  return getProject(app, actor, publicId);
}

export async function setMembers(app: App, actor: Actor, publicId: string, input: z.infer<typeof membersInput>, requestId: string) {
  const removedSelf = await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, publicId, true);
    if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const ids = input.members.map((m) => m.userId);
    if (new Set(ids).size !== ids.length) throw invalid("members", "DUPLICATE");
    if (!input.members.some((m) => m.role === "owner")) throw invalid("members", "REQUIRED");
    const rows = ids.length
      ? await tx
          .select()
          .from(users)
          .where(and(inArray(users.publicId, ids), eq(users.organizationId, actor.organizationId), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])))
      : [];
    if (rows.length !== ids.length) throw invalid("members", "NOT_ALLOWED");
    const before = await tx.select({ membership: projectMembers, publicId: users.publicId }).from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId)).where(eq(projectMembers.projectId, project.id));
    if (input.expectedMembers) {
      const existing = before.map(({ membership, publicId: id }) => `${id}:${membership.role}`).sort();
      const expected = input.expectedMembers.map(({ userId, role }) => `${userId}:${role}`).sort();
      if (existing.join() !== expected.join()) throw fail("VERSION_CONFLICT");
    }
    await tx.delete(projectMembers).where(eq(projectMembers.projectId, project.id));
    await tx.insert(projectMembers).values(
      input.members.map((m) => {
        const user = rows.find((r) => r.publicId === m.userId)!;
        const kept = before.find(({ membership }) => membership.userId === user.id)?.membership;
        return { projectId: project.id, userId: user.id, role: m.role, addedAt: kept?.addedAt ?? app.now(), addedBy: kept?.addedBy ?? actor.userId };
      }),
    );
    // 빠진 구성원의 이 프로젝트 저장소 담당을 지운다(코드·상태 정의서 19.2).
    await clearOwners(tx, actor, requestId, before.map(({ membership }) => membership.userId).filter((id) => !rows.some((r) => r.id === id)), project.id);
    await audit(tx, { actor, requestId }, { action: "project.members_set", targetType: "project", targetId: project.publicId, after: input.members });
    return actor.role === "agent" && !ids.includes(actor.userPublicId);
  });
  if (removedSelf) return { id: publicId, accessRemoved: true };
  return getProject(app, actor, publicId);
}

// ── 작업 ────────────────────────────────────────────────────────

/** 작업 응답을 여러 건 한꺼번에 만든다. 작업 수와 상관없이 쿼리 수가 일정하다. */
export async function taskViews(db: Db, actor: Actor, list: Task[]) {
  if (!list.length) return [];
  const idsOf = (pick: (task: Task) => number | null) => [...new Set(list.map(pick).filter((id): id is number => id !== null))];
  const taskIds = list.map((task) => task.id);
  const assigneeIds = idsOf((task) => task.assigneeUserId);
  const cycleIds = idsOf((task) => task.cycleId);
  const parentIds = idsOf((task) => task.parentTicketId);
  const predecessorIds = idsOf((task) => task.predecessorId);
  const scope = await ticketScope(db, actor);
  const assignees = assigneeIds.length ? await db.select({ id: users.id, publicId: users.publicId, name: users.name }).from(users).where(inArray(users.id, assigneeIds)) : [];
  const cycleRows = cycleIds.length ? await db.select({ id: cycles.id, publicId: cycles.publicId }).from(cycles).where(inArray(cycles.id, cycleIds)) : [];
  const projectRows = await db.select({ id: projects.id, publicId: projects.publicId }).from(projects).where(inArray(projects.id, idsOf((task) => task.projectId)));
  const counts = await db.select({ taskId: tickets.taskId, n: sql<number>`count(*)::int` }).from(tickets).where(and(scope, inArray(tickets.taskId, taskIds))).groupBy(tickets.taskId);
  const parents = parentIds.length
    ? await db.select({ key: tickets.id, id: tickets.publicId, number: tickets.number, title: tickets.title }).from(tickets).where(and(scope, inArray(tickets.id, parentIds)))
    : [];
  const predecessors = predecessorIds.length
    ? await db.select({ key: tasks.id, id: tasks.publicId, title: tasks.title, status: tasks.status }).from(tasks).where(inArray(tasks.id, predecessorIds))
    : [];
  const github = await taskIssueSummaries(db, taskIds);
  return list.map((task) => {
    const assignee = assignees.find((row) => row.id === task.assigneeUserId);
    const parent = parents.find((row) => row.key === task.parentTicketId);
    const predecessor = predecessors.find((row) => row.key === task.predecessorId);
    return {
      id: task.publicId,
      projectId: projectRows.find((row) => row.id === task.projectId)!.publicId,
      cycleId: cycleRows.find((row) => row.id === task.cycleId)?.publicId ?? null,
      parentTicket: parent ? { id: parent.id, number: ticketNumber(parent.number), title: parent.title } : null,
      predecessor: predecessor ? { id: predecessor.id, title: predecessor.title, status: predecessor.status } : null,
      title: task.title,
      description: task.description,
      assignee: assignee ? { id: assignee.publicId, name: assignee.name } : null,
      startDate: task.startDate,
      dueDate: task.dueDate,
      status: task.status,
      progress: task.progress,
      version: task.version,
      ticketCount: counts.find((row) => row.taskId === task.id)?.n ?? 0,
      github: github.get(task.id) ?? null,
      createdAt: iso(task.createdAt),
      updatedAt: iso(task.updatedAt),
    };
  });
}

const taskView = async (db: Db, actor: Actor, task: Task) => (await taskViews(db, actor, [task]))[0];

/** 작업 목록 한 번의 상한. 넘으면 truncated 로 알린다(API 명세 13장). */
export const TASK_LIST_MAX = 2000;

export async function listTasks(app: App, actor: Actor, publicId: string, query: { status: string | null; cycle: string | null }) {
  const project = await findProject(app.db, actor, publicId);
  if (query.status && !(TASK_STATUSES as readonly string[]).includes(query.status)) throw invalid("status", "NOT_ALLOWED");
  let cycleCondition;
  if (query.cycle === "backlog") cycleCondition = isNull(tasks.cycleId);
  else if (query.cycle) {
    const [cycle] = await app.db.select().from(cycles).where(and(eq(cycles.publicId, uuid.safeParse(query.cycle).data ?? NO_ID), eq(cycles.projectId, project.id)));
    if (!cycle) throw invalid("cycle", "NOT_ALLOWED");
    cycleCondition = eq(tasks.cycleId, cycle.id);
  }
  const rows = await app.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, project.id), query.status ? eq(tasks.status, query.status as TaskStatus) : undefined, cycleCondition))
    // 끝난 작업을 뒤로 보낸다. 상한을 넘어 잘려도 남은 일이 빠지지 않는다.
    .orderBy(sql`(${tasks.status} = 'done')`, asc(tasks.status), asc(tasks.dueDate), asc(tasks.id))
    .limit(TASK_LIST_MAX + 1);
  return { items: await taskViews(app.db, actor, rows.slice(0, TASK_LIST_MAX)), truncated: rows.length > TASK_LIST_MAX };
}

/** 작업 칸을 확인하고 내부 값으로 바꾼다. */
async function resolveTaskFields(tx: Db, actor: Actor, project: Project, input: Partial<z.infer<typeof taskInput>>, current?: Task) {
  const out: Partial<Task> = {};
  if (input.title !== undefined) out.title = input.title;
  if (input.description !== undefined) out.description = input.description ?? null;
  if (input.startDate !== undefined) out.startDate = input.startDate ?? null;
  if (input.dueDate !== undefined) out.dueDate = input.dueDate ?? null;
  if (input.parentTicketId !== undefined) {
    if (current?.parentTicketId) {
      const [previous] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, current.parentTicketId), await ticketScope(tx, actor)));
      if (!previous) throw fail("RESOURCE_NOT_FOUND");
    }
    out.parentTicketId = null;
    if (input.parentTicketId) {
      const [parent] = await tx.select({ id: tickets.id }).from(tickets)
        .where(and(eq(tickets.publicId, input.parentTicketId), eq(tickets.projectId, project.id), await ticketScope(tx, actor))).for("key share");
      if (!parent) throw invalid("parentTicketId", "NOT_ALLOWED");
      out.parentTicketId = parent.id;
    }
  }
  if (input.predecessorId !== undefined) {
    out.predecessorId = null;
    if (input.predecessorId) {
      const [predecessor] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.publicId, input.predecessorId), eq(tasks.projectId, project.id)));
      if (!predecessor) throw invalid("predecessorId", "NOT_ALLOWED");
      if (current) {
        const cycle = await tx.execute(sql`WITH RECURSIVE chain AS (
          SELECT id, predecessor_id FROM tasks WHERE id = ${predecessor.id}
          UNION SELECT task.id, task.predecessor_id FROM tasks task JOIN chain ON task.id = chain.predecessor_id
        ) SELECT id FROM chain WHERE id = ${current.id}`);
        if (cycle.rows.length) throw invalid("predecessorId", "NOT_ALLOWED");
      }
      out.predecessorId = predecessor.id;
    }
  }
  const start = out.startDate !== undefined ? out.startDate : (current?.startDate ?? null);
  const due = out.dueDate !== undefined ? out.dueDate : (current?.dueDate ?? null);
  if (start && due && due < start) throw invalid("dueDate", "NOT_ALLOWED");
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === null) out.assigneeUserId = null;
    else {
      const [user] = await tx
        .select()
        .from(users)
        .where(and(eq(users.publicId, input.assigneeId), eq(users.organizationId, actor.organizationId), eq(users.status, "active"), inArray(users.role, ["admin", "agent"])));
      if (!user) throw invalid("assigneeId", "NOT_ALLOWED");
      out.assigneeUserId = user.id;
    }
  }
  if (input.cycleId !== undefined) {
    if (input.cycleId === null) out.cycleId = null;
    else {
      const [cycle] = await tx.select().from(cycles).where(and(eq(cycles.publicId, input.cycleId), eq(cycles.projectId, project.id), eq(cycles.status, "open")));
      if (!cycle) throw invalid("cycleId", "NOT_ALLOWED");
      out.cycleId = cycle.id;
    }
  }
  const status = input.status ?? current?.status ?? "todo";
  if (input.status !== undefined) out.status = input.status;
  if (status === "done") out.progress = 100;
  else if (input.progress !== undefined) out.progress = input.progress;
  else if (current?.status === "done" && input.status) out.progress = 0;
  return out;
}

export async function createTask(app: App, actor: Actor, projectPublicId: string, input: z.infer<typeof taskInput>, key: string | null, requestId: string) {
  if (actor.token && !key) throw fail("INVALID_REQUEST");
  const hash = requestHashOf({ project: projectPublicId, ...input });
  const taskId = await app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, projectPublicId, true);
    await assertWriter(tx, actor, project.id);
    if (!project.isActive) throw fail("ACTION_NOT_ALLOWED");
    if (key) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`request:${actor.userId}:${key}`}, 0))`);
      const [replay] = await tx.select().from(requestKeys).where(and(eq(requestKeys.userId, actor.userId), eq(requestKeys.idempotencyKey, key)));
      if (replay) {
        if (replay.requestHash !== hash || !replay.taskId) throw fail("IDEMPOTENCY_CONFLICT");
        return { id: replay.taskId, created: false };
      }
    }
    const fields = await resolveTaskFields(tx, actor, project, input);
    const [task] = await tx
      .insert(tasks)
      .values({ projectId: project.id, title: input.title, createdBy: actor.userId, ...fields })
      .returning();
    for (const source of input.sources ?? []) await addSource(tx, task, source);
    if (key) await tx.insert(requestKeys).values({ userId: actor.userId, idempotencyKey: key, requestHash: hash, taskId: task.id });
    await audit(tx, { actor, requestId }, { action: "task.created", targetType: "task", targetId: task.publicId, after: { title: task.title, project: project.publicId } });
    if (task.assigneeUserId) {
      await notify(app, tx, { kind: "task_assigned", organizationId: actor.organizationId, userIds: [task.assigneeUserId], actorUserId: actor.userId, taskId: task.id, detail: { title: task.title, projectId: project.publicId, taskId: task.publicId } });
    }
    return { id: task.id, created: true };
  });
  const [task] = await app.db.select().from(tasks).where(eq(tasks.id, taskId.id));
  return { created: taskId.created, task: await taskView(app.db, actor, task) };
}

export async function findTask(db: Db, actor: Actor, publicId: string, lock = false) {
  assertStaff(actor);
  const select = db
    .select({ task: tasks, project: projects })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.publicId, uuid.safeParse(publicId).data ?? NO_ID), projectScope(actor)));
  const [row] = lock ? await select.for("update", { of: tasks }) : await select;
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  return row;
}

export async function getTask(app: App, actor: Actor, publicId: string) {
  const { task } = await findTask(app.db, actor, publicId);
  const linked = await app.db
    .select({ id: tickets.publicId, number: tickets.number, title: tickets.title, status: tickets.status })
    .from(tickets)
    .where(and(or(eq(tickets.taskId, task.id), task.parentTicketId ? eq(tickets.id, task.parentTicketId) : undefined), await ticketScope(app.db, actor)))
    .orderBy(desc(tickets.id))
    .limit(100);
  return { ...(await taskView(app.db, actor, task)), work: await taskWork(app.db, actor, task), tickets: linked.map((t) => ({ ...t, number: ticketNumber(t.number) })) };
}

export async function updateTask(app: App, actor: Actor, publicId: string, input: z.infer<typeof taskPatch>, requestId: string) {
  await app.db.transaction(async (tx) => {
    if (input.predecessorId !== undefined) {
      const { project } = await findTask(tx, actor, publicId);
      await findProject(tx, actor, project.publicId, true);
    }
    const { task, project } = await findTask(tx, actor, publicId, true);
    await assertWriter(tx, actor, project.id);
    if (task.version !== input.expectedVersion) throw fail("VERSION_CONFLICT");
    const { expectedVersion, work, ...change } = input;
    if (work && Object.keys(change).length) throw fail("INVALID_REQUEST");
    if (change.status === "done") {
      const missing = completionGaps(await workHistory(tx, task.id));
      if (missing.length) throw fail("TASK_NOT_READY", { missing });
    }
    void expectedVersion;
    await assertTaskEditable(tx, task, change);
    const fields = work
      ? await recordWork(app, tx, actor, task, project.publicId, work)
      : await resolveTaskFields(tx, actor, project, change, task);
    await tx
      .update(tasks)
      .set({ ...fields, version: task.version + 1, updatedAt: app.now() })
      .where(eq(tasks.id, task.id));
    await audit(tx, { actor, requestId }, { action: "task.updated", targetType: "task", targetId: task.publicId, after: work ? { work: work.kind } : change });
    if (fields.assigneeUserId && fields.assigneeUserId !== task.assigneeUserId) {
      await notify(app, tx, { kind: "task_assigned", organizationId: actor.organizationId, userIds: [fields.assigneeUserId], actorUserId: actor.userId, taskId: task.id, detail: { title: fields.title ?? task.title, projectId: project.publicId, taskId: task.publicId } });
    }
  });
  return getTask(app, actor, publicId);
}

// ── 주기 동작 ───────────────────────────────────────────────────

async function findCycle(tx: Db, actor: Actor, publicId: string) {
  assertStaff(actor);
  const [row] = await tx
    .select({ cycle: cycles, project: projects })
    .from(cycles)
    .innerJoin(projects, eq(projects.id, cycles.projectId))
    .where(and(eq(cycles.publicId, uuid.safeParse(publicId).data ?? NO_ID), projectScope(actor)))
    .for("update", { of: cycles });
  if (!row) throw fail("RESOURCE_NOT_FOUND");
  if (row.cycle.status !== "open") throw fail("INVALID_TRANSITION");
  return row;
}

export async function confirmScope(app: App, actor: Actor, cyclePublicId: string, reason: string, requestId: string) {
  const projectId = await app.db.transaction(async (tx) => {
    const { cycle, project } = await findCycle(tx, actor, cyclePublicId);
    await assertWriter(tx, actor, project.id);
    if (cycle.scopeConfirmedAt) throw fail("INVALID_TRANSITION");
    await tx.update(cycles).set({ scopeConfirmedAt: app.now(), scopeConfirmedBy: actor.userId, scopeReason: reason }).where(eq(cycles.id, cycle.id));
    await audit(tx, { actor, requestId }, { action: "cycle.scope_confirmed", targetType: "cycle", targetId: cycle.publicId, reason });
    return project.publicId;
  });
  return getProject(app, actor, projectId);
}

export async function confirmStage(app: App, actor: Actor, cyclePublicId: string, input: z.infer<typeof confirmationInput>, requestId: string) {
  const projectId = await app.db.transaction(async (tx) => {
    const { cycle, project } = await findCycle(tx, actor, cyclePublicId);
    await assertWriter(tx, actor, project.id);
    const { confirmable } = await stageOf(tx, cycle);
    if (confirmable !== input.stage) throw fail("INVALID_TRANSITION");
    await tx.insert(stageConfirmations).values({ cycleId: cycle.id, stage: input.stage, reason: input.reason, confirmedBy: actor.userId });
    await audit(tx, { actor, requestId }, { action: `cycle.${input.stage}_confirmed`, targetType: "cycle", targetId: cycle.publicId, reason: input.reason });
    return project.publicId;
  });
  return getProject(app, actor, projectId);
}

export async function completeCycle(app: App, actor: Actor, cyclePublicId: string, requestId: string) {
  const projectId = await app.db.transaction(async (tx) => {
    const { cycle, project } = await findCycle(tx, actor, cyclePublicId);
    if (!(await isProjectOwner(tx, actor, project.id))) throw fail("ACTION_NOT_ALLOWED");
    const { stage } = await stageOf(tx, cycle);
    if (stage !== "done") throw fail("INVALID_TRANSITION");
    await tx.update(cycles).set({ status: "completed", completedAt: app.now(), completedBy: actor.userId }).where(eq(cycles.id, cycle.id));
    await tx.insert(cycles).values({ projectId: project.id, number: cycle.number + 1 });
    await audit(tx, { actor, requestId }, { action: "cycle.completed", targetType: "cycle", targetId: cycle.publicId });
    return project.publicId;
  });
  return getProject(app, actor, projectId);
}

// ── 간트(코드·상태 정의서 14.5, API 명세 18.4) ──────────────────

const DAY_MS = 86_400_000;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export async function projectSchedule(app: App, actor: Actor, publicId: string, query: { from: string | null; to: string | null }) {
  const project = await findProject(app.db, actor, publicId);
  const today = app.now().getTime();
  const valid = (v: string | null, field: string) => {
    if (v === null) return null;
    if (!dateOnly.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw invalid(field, "INVALID_FORMAT");
    return v;
  };
  const from = valid(query.from, "from") ?? new Date(today - 30 * DAY_MS).toISOString().slice(0, 10);
  const to = valid(query.to, "to") ?? new Date(today + 30 * DAY_MS).toISOString().slice(0, 10);
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
  if (span < 0 || span > 366) throw invalid("to", "NOT_ALLOWED");

  const predecessor = alias(tasks, "predecessor");
  const rows = await app.db
    .select({ task: tasks, assigneeId: users.publicId, assigneeName: users.name, cycleId: cycles.publicId, cycleNumber: cycles.number, predecessor: { id: predecessor.publicId, title: predecessor.title, status: predecessor.status } })
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.assigneeUserId))
    .leftJoin(cycles, eq(cycles.id, tasks.cycleId))
    .leftJoin(predecessor, eq(predecessor.id, tasks.predecessorId))
    .where(eq(tasks.projectId, project.id))
    .orderBy(sql`coalesce(${tasks.startDate}, ${tasks.dueDate}) nulls last`, asc(tasks.id));
  const scheduled = [];
  const unscheduled = [];
  for (const r of rows) {
    const t = r.task;
    if (!t.startDate && !t.dueDate) {
      unscheduled.push({ id: t.publicId, title: t.title, status: t.status, progress: t.progress });
      continue;
    }
    const start = t.startDate ?? t.dueDate!;
    const end = t.dueDate ?? t.startDate!;
    if (end < from || start > to) continue;
    scheduled.push({
      id: t.publicId,
      title: t.title,
      status: t.status,
      progress: t.progress,
      startDate: t.startDate,
      dueDate: t.dueDate,
      version: t.version,
      assignee: r.assigneeId ? { id: r.assigneeId, name: r.assigneeName! } : null,
      cycle: r.cycleId ? { id: r.cycleId, number: r.cycleNumber! } : null,
      predecessor: r.predecessor,
    });
  }
  return { from, to, tasks: scheduled, unscheduled };
}

// ── GitHub Project·배포 이력·주기 운영 반영 근거(API 명세 19.1, 19.4) ──

export const githubProjectInput = z.strictObject({ githubProjectId: z.string().trim().min(1).max(100).nullable() });
export const releaseInput = z.strictObject({ deploymentId: uuid });

export async function setGithubProject(app: App, actor: Actor, publicId: string, githubProjectId: string | null, requestId: string) {
  return app.db.transaction(async (tx) => {
    const project = await findProject(tx, actor, publicId, true);
    await assertWriter(tx, actor, project.id);
    await tx.update(projects).set({ githubProjectId, version: project.version + 1, updatedAt: app.now() }).where(eq(projects.id, project.id));
    let queued = 0;
    if (githubProjectId) {
      // 이미 연결된 이관도 등록한다. 실패했던 등록은 다시 시도한다.
      const linked = await tx
        .select({ id: githubTransfers.id })
        .from(githubTransfers)
        .innerJoin(tickets, eq(tickets.id, githubTransfers.ticketId))
        .where(and(eq(tickets.projectId, project.id), eq(githubTransfers.status, "linked")));
      for (const row of linked) if (await enqueueProjectItem(app, tx, row.id, true)) queued++;
    }
    await audit(tx, { actor, requestId }, { action: "project.github_project_set", targetType: "project", targetId: project.publicId, before: { githubProjectId: project.githubProjectId }, after: { githubProjectId } });
    return { githubProjectId, queued };
  });
}

export async function projectDeployments(
  app: App,
  actor: Actor,
  publicId: string,
  query: { environment: string | null; result: string | null; kind: string | null; repository: string | null; limit: number; cursor: string | null },
) {
  const project = await findProject(app.db, actor, publicId);
  // 프로젝트의 모든 연결(뺀 연결 포함) 저장소의 기록을 합친다(코드·상태 정의서 19.5).
  const linked = await app.db
    .selectDistinct({ id: githubRepositories.id, publicId: githubRepositories.publicId })
    .from(projectRepositories)
    .innerJoin(githubRepositories, eq(githubRepositories.id, projectRepositories.repositoryId))
    .where(eq(projectRepositories.projectId, project.id));
  const kinds = ["release", "deployment", "rollback", "approval"];
  const results = ["published", "success", "failure", "approved", "rejected"];
  if (query.kind && !kinds.includes(query.kind)) throw invalid("kind", "NOT_ALLOWED");
  if (query.result && !results.includes(query.result)) throw invalid("result", "NOT_ALLOWED");
  const repoIds = query.repository ? linked.filter((r) => r.publicId === query.repository).map((r) => r.id) : linked.map((r) => r.id);
  if (query.repository && !repoIds.length) throw invalid("repository", "NOT_ALLOWED");
  if (!repoIds.length) return { items: [], nextCursor: null };
  const rows = await app.db
    .select({ row: deploymentRecords, cursorTime: cursorTime(deploymentRecords.occurredAt), cursorId: deploymentRecords.id })
    .from(deploymentRecords)
    .where(
      and(
        inArray(deploymentRecords.repositoryId, repoIds),
        query.environment ? eq(deploymentRecords.environment, query.environment) : undefined,
        query.result ? eq(deploymentRecords.result, query.result as "success") : undefined,
        query.kind ? eq(deploymentRecords.kind, query.kind as "deployment") : undefined,
        afterCursor(app.env.AUTH_SECRET, query.cursor, deploymentRecords.occurredAt, deploymentRecords.id),
      ),
    )
    .orderBy(desc(deploymentRecords.occurredAt), desc(deploymentRecords.id))
    .limit(query.limit + 1);
  const page = pageOf(app.env.AUTH_SECRET, rows, query.limit);
  const labels = await labelsOf(app.db, project.id, page.items.map((r) => r.row.repositoryId));
  const items = [];
  for (const { row } of page.items) {
    const designated = await app.db
      .select({ id: cycles.publicId, number: cycles.number })
      .from(cycleReleases)
      .innerJoin(cycles, eq(cycles.id, cycleReleases.cycleId))
      .where(and(eq(cycles.projectId, project.id), eq(cycleReleases.deploymentRecordId, row.id)));
    const repo = labels.get(row.repositoryId)!;
    items.push({ ...recordView(row), repository: { id: repo.id, label: repo.label, fullName: repo.fullName, removed: repo.removed }, designatedCycles: designated });
  }
  return { items, nextCursor: page.nextCursor };
}

async function projectCycle(tx: Db, actor: Actor, projectPublicId: string, cyclePublicId: string) {
  const project = await findProject(tx, actor, projectPublicId, true);
  await assertWriter(tx, actor, project.id);
  const [cycle] = await tx
    .select()
    .from(cycles)
    .where(and(eq(cycles.publicId, uuid.safeParse(cyclePublicId).data ?? NO_ID), eq(cycles.projectId, project.id)))
    .for("update");
  if (!cycle) throw fail("RESOURCE_NOT_FOUND");
  if (cycle.status !== "open") throw invalid("cycleId", "NOT_ALLOWED");
  return { project, cycle };
}

export async function setCycleRelease(app: App, actor: Actor, projectPublicId: string, cyclePublicId: string, deploymentPublicId: string, requestId: string) {
  await app.db.transaction(async (tx) => {
    const { project, cycle } = await projectCycle(tx, actor, projectPublicId, cyclePublicId);
    const [record] = await tx.select().from(deploymentRecords).where(eq(deploymentRecords.publicId, uuid.safeParse(deploymentPublicId).data ?? NO_ID));
    // 프로젝트의 빠지지 않은 연결 저장소의 운영·성공·롤백되지 않은 배포만. 저장소마다 하나(코드·상태 정의서 19.5).
    const links = await activeLinks(tx, project.id);
    const link = record && links.find((l) => l.repo.id === record.repositoryId);
    if (!record || !link || record.kind !== "deployment" || record.result !== "success" || !record.isProduction || record.rolledBackAt) {
      throw invalid("deploymentId", "NOT_ALLOWED");
    }
    await tx
      .insert(cycleReleases)
      .values({ cycleId: cycle.id, repositoryId: record.repositoryId, deploymentRecordId: record.id, setBy: actor.userId, setAt: app.now() })
      .onConflictDoUpdate({ target: [cycleReleases.cycleId, cycleReleases.repositoryId], set: { deploymentRecordId: record.id, setBy: actor.userId, setAt: app.now() } });
    await audit(tx, { actor, requestId }, {
      action: "cycle.release_set",
      targetType: "cycle",
      targetId: cycle.publicId,
      after: { deploymentId: record.publicId, version: record.releaseVersion, repository: link.repo.fullName },
    });
  });
  return getProject(app, actor, projectPublicId);
}

/** 저장소의 지정을 푼다. 저장소를 비우면 기본 저장소의 지정(API 명세 23.4). */
export async function clearCycleRelease(app: App, actor: Actor, projectPublicId: string, cyclePublicId: string, repositoryPublicId: string | null, requestId: string) {
  await app.db.transaction(async (tx) => {
    const { project, cycle } = await projectCycle(tx, actor, projectPublicId, cyclePublicId);
    let repo: { id: number; fullName: string } | undefined;
    if (repositoryPublicId) {
      [repo] = await tx
        .select({ id: githubRepositories.id, fullName: githubRepositories.fullName })
        .from(githubRepositories)
        .where(and(eq(githubRepositories.publicId, uuid.safeParse(repositoryPublicId).data ?? NO_ID), eq(githubRepositories.organizationId, actor.organizationId)));
    } else {
      repo = (await activeLinks(tx, project.id)).find((l) => l.link.isDefault)?.repo;
    }
    if (!repo) throw invalid("repository", "NOT_ALLOWED");
    await tx.delete(cycleReleases).where(and(eq(cycleReleases.cycleId, cycle.id), eq(cycleReleases.repositoryId, repo.id)));
    await audit(tx, { actor, requestId }, { action: "cycle.release_cleared", targetType: "cycle", targetId: cycle.publicId, after: { repository: repo.fullName } });
  });
  return getProject(app, actor, projectPublicId);
}
