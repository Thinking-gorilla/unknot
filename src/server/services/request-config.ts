import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { fieldVisible, type RequestFieldRule } from "@/lib/project-workspace";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { assignmentRules, organizations, requestTypeSettings, teams, type TicketType, type TypeVisibility } from "../db/schema";
import { ApiError, fail, invalid, type FieldError } from "../http/errors";
import { uuid } from "../http/input";
import type { Db } from "./accounts";
import { audit } from "./audit";
// tickets.ts가 이 모듈을 불러오므로, 모듈을 읽을 때 쓰는 값은 여기 둔다(순환 참조).
import { activeSubtypes, ALLOWED_EXTRA, type TicketFields } from "./ticket-core";

const TICKET_TYPES = ["incident", "bug", "service_request", "improvement"] as const;

/** 요청 양식 설정과 포털 카탈로그(코드·상태 정의서 17.1~17.3, API 명세 21.1·21.2). */

const VISIBILITIES = ["public", "portal", "staff"] as const;
export type Audience = "portal" | "public" | "staff";

type Setting = { type: TicketType; isActive: boolean; visibility: TypeVisibility; requiredFields: string[]; conditionalFields: RequestFieldRule[] };

const configurableFields = (type: TicketType): (keyof TicketFields)[] => type === "incident" ? ["environment", "reproSteps", "expectedResult"] : ALLOWED_EXTRA[type];

export function allowedExtraFor(setting: Setting) {
  const configured = new Set([...setting.requiredFields, ...setting.conditionalFields.flatMap(({ whenField, field }) => [whenField, field])]);
  return configurableFields(setting.type).filter((field) => ALLOWED_EXTRA[setting.type].includes(field) || configured.has(field));
}

export async function settingsOf(db: Db, organizationId: number): Promise<Setting[]> {
  const rows = await db.select().from(requestTypeSettings).where(eq(requestTypeSettings.organizationId, organizationId));
  return TICKET_TYPES.map((type) => {
    const row = rows.find((r) => r.ticketType === type);
    return { type, isActive: row?.isActive ?? true, visibility: row?.visibility ?? "public", requiredFields: row?.requiredFields ?? [], conditionalFields: row?.conditionalFields ?? [] };
  });
}

async function versionOf(db: Db, organizationId: number) {
  const [org] = await db.select({ v: organizations.requestConfigVersion }).from(organizations).where(eq(organizations.id, organizationId));
  return org.v;
}

const visibleTo = (s: Setting, audience: Audience) => audience === "staff" || (s.isActive && (s.visibility === "public" || (audience === "portal" && s.visibility === "portal")));

/**
 * 접수할 때의 양식 검사(17.3). 포털·공개 양식·위젯 접수가 부른다.
 * 메일·모니터링 접수와 직원의 재분류에는 쓰지 않는다.
 */
export async function applyRequestRules(db: Db, organizationId: number, audience: Audience, input: TicketFields, configVersion?: number) {
  if (configVersion !== undefined && configVersion !== (await versionOf(db, organizationId))) throw fail("VERSION_CONFLICT");
  const setting = (await settingsOf(db, organizationId)).find((s) => s.type === input.type)!;
  if (!visibleTo(setting, audience)) throw invalid("type", "NOT_ALLOWED");
  const fields: FieldError[] = [];
  for (const name of setting.requiredFields) {
    const value = input[name as keyof TicketFields];
    if (typeof value !== "string" || !value.trim()) fields.push({ field: name, code: "REQUIRED" });
  }
  for (const name of new Set(setting.conditionalFields.map((rule) => rule.field))) {
    const value = input[name as keyof TicketFields];
    const present = typeof value === "string" && !!value.trim();
    const visible = fieldVisible(name, setting.conditionalFields, input);
    if (visible && !present) fields.push({ field: name, code: "REQUIRED" });
    if (!visible && present) fields.push({ field: name, code: "NOT_ALLOWED" });
  }
  if (fields.length) throw new ApiError("VALIDATION_FAILED", { fields });
}

/** 공개 양식·위젯에서 고를 수 있는 유형과 필수 항목. */
export async function publicTypes(db: Db, organizationId: number) {
  const settings = (await settingsOf(db, organizationId)).filter((s) => visibleTo(s, "public"));
  return {
    types: settings.map((s) => s.type),
    requiredFields: Object.fromEntries(settings.map((s) => [s.type, s.requiredFields])),
    allowedFields: Object.fromEntries(settings.map((s) => [s.type, allowedExtraFor(s)])),
    conditionalFields: Object.fromEntries(settings.map((s) => [s.type, s.conditionalFields])),
  };
}

const ENTRIES = [
  { key: "incident", type: "incident", subtype: null },
  { key: "improvement", type: "improvement", subtype: null },
  { key: "inquiry", type: "service_request", subtype: "inquiry" },
] as const;

export async function portalCatalog(app: App, actor: Actor) {
  const audience: Audience = isStaff(actor.role) ? "staff" : "portal";
  const settings = (await settingsOf(app.db, actor.organizationId)).filter((s) => visibleTo(s, audience));
  const subtypes = await activeSubtypes(app.db, actor.organizationId);
  const open = (type: TicketType) => settings.some((s) => s.type === type);
  const entries: Record<string, unknown>[] = ENTRIES.filter((e) => open(e.type) && (e.subtype === null || subtypes.some((s) => s.code === e.subtype))).map((e) => ({ ...e }));
  entries.push({ key: "faq" }, { key: "my_tickets" });
  return {
    configVersion: await versionOf(app.db, actor.organizationId),
    entries,
    types: settings.map((s) => ({ type: s.type, requiredFields: s.requiredFields, conditionalFields: s.conditionalFields, allowedFields: allowedExtraFor(s) })),
    subtypes,
  };
}

// ── 관리자 설정 ─────────────────────────────────────────────────

export const requestConfigInput = z.strictObject({
  version: z.number().int().min(1),
  types: z
    .array(
      z.strictObject({
        type: z.enum(TICKET_TYPES),
        isActive: z.boolean(),
        visibility: z.enum(VISIBILITIES),
        requiredFields: z.array(z.string().max(30)).max(10),
        conditionalFields: z.array(z.strictObject({ whenField: z.string().max(30), equals: z.string().trim().min(1).max(100), field: z.string().max(30) })).max(10).optional(),
        defaultTeamId: uuid.nullable(),
      }),
    )
    .length(TICKET_TYPES.length),
});

async function typeRules(db: Db, organizationId: number) {
  return db
    .select({ rule: assignmentRules, team: teams })
    .from(assignmentRules)
    .innerJoin(teams, eq(teams.id, assignmentRules.teamId))
    .where(and(eq(assignmentRules.organizationId, organizationId), isNull(assignmentRules.projectId)));
}

export async function getRequestConfig(app: App, actor: Actor, db: Db = app.db) {
  const settings = await settingsOf(db, actor.organizationId);
  const rules = await typeRules(db, actor.organizationId);
  return {
    version: await versionOf(db, actor.organizationId),
    types: settings.map((s) => {
      const rule = rules.find((r) => r.rule.ticketType === s.type);
      return { ...s, allowedFields: ALLOWED_EXTRA[s.type], conditionalChoices: configurableFields(s.type), defaultTeam: rule ? { id: rule.team.publicId, name: rule.team.name } : null };
    }),
  };
}

export async function putRequestConfig(app: App, actor: Actor, input: z.infer<typeof requestConfigInput>, requestId: string) {
  return app.db.transaction(async (tx) => {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, actor.organizationId)).for("update");
    if (org.requestConfigVersion !== input.version) throw fail("VERSION_CONFLICT");
    if (new Set(input.types.map((t) => t.type)).size !== TICKET_TYPES.length) throw invalid("types", "INVALID_FORMAT");
    const before = await getRequestConfig(app, actor, tx);
    const fields: FieldError[] = [];
    const teamIds = new Map<string, number>();
    for (const item of input.types) {
      const allowed = configurableFields(item.type) as string[];
      if (item.requiredFields.some((f) => !(ALLOWED_EXTRA[item.type] as string[]).includes(f)) || new Set(item.requiredFields).size !== item.requiredFields.length) {
        fields.push({ field: "requiredFields", code: "NOT_ALLOWED" });
      }
      const conditions = item.conditionalFields ?? before.types.find((type) => type.type === item.type)?.conditionalFields ?? [];
      const targets = new Set(conditions.map(({ field }) => field));
      if (conditions.some(({ whenField, field }) => !allowed.includes(whenField) || !allowed.includes(field) || targets.has(whenField) || item.requiredFields.includes(field))) {
        fields.push({ field: "conditionalFields", code: "NOT_ALLOWED" });
      }
      if (item.defaultTeamId) {
        const [team] = await tx
          .select({ id: teams.id })
          .from(teams)
          .where(and(eq(teams.publicId, item.defaultTeamId), eq(teams.organizationId, actor.organizationId), eq(teams.isActive, true)));
        if (!team) fields.push({ field: "defaultTeamId", code: "NOT_ALLOWED" });
        else teamIds.set(item.type, team.id);
      }
    }
    if (fields.length) throw new ApiError("VALIDATION_FAILED", { fields: [...new Map(fields.map((f) => [f.field, f])).values()] });
    const now = app.now();
    for (const item of input.types) {
      const values = { isActive: item.isActive, visibility: item.visibility, requiredFields: item.requiredFields,
        conditionalFields: item.conditionalFields ?? before.types.find((type) => type.type === item.type)?.conditionalFields ?? [], updatedBy: actor.userId, updatedAt: now };
      await tx
        .insert(requestTypeSettings)
        .values({ organizationId: actor.organizationId, ticketType: item.type, ...values })
        .onConflictDoUpdate({ target: [requestTypeSettings.organizationId, requestTypeSettings.ticketType], set: values });
      const where = and(eq(assignmentRules.organizationId, actor.organizationId), isNull(assignmentRules.projectId), eq(assignmentRules.ticketType, item.type));
      const [rule] = await tx.select().from(assignmentRules).where(where);
      const teamId = teamIds.get(item.type);
      if (!teamId) {
        if (rule) await tx.delete(assignmentRules).where(eq(assignmentRules.id, rule.id));
      } else if (!rule) {
        await tx.insert(assignmentRules).values({ organizationId: actor.organizationId, ticketType: item.type, teamId });
      } else if (rule.teamId !== teamId) {
        // 팀이 바뀌면 그 팀에 없을 수 있는 담당자 지정은 지운다.
        await tx.update(assignmentRules).set({ teamId, assigneeUserId: null, updatedAt: now }).where(eq(assignmentRules.id, rule.id));
      }
    }
    await tx.update(organizations).set({ requestConfigVersion: org.requestConfigVersion + 1 }).where(eq(organizations.id, org.id));
    const after = await getRequestConfig(app, actor, tx);
    await audit(tx, { actor, requestId }, { action: "request_config.updated", targetType: "organization", targetId: org.publicId, before, after });
    return after;
  });
}

