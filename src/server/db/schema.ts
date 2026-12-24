// 실행 스키마. 설계의 원본은 docs/DB설계서/스키마.sql 이고, 이 파일에서 만든 마이그레이션이
// 같은 구조를 만드는지 `pnpm check:design` 이 비교한다. 설계를 먼저 고친 뒤 이 파일을 맞춘다.
import { sql } from "drizzle-orm";
import type { MergeBack, ReleaseCandidate, ReleaseEnvironment, ReleaseKind, ReleasePromotion, ReleaseQa, ReleaseReference } from "@/lib/release-plans";
import type { TicketWorkPhase } from "@/lib/ticket-work";
import type { RequestFieldRule } from "@/lib/project-workspace";
import type { TicketAnalysis } from "@/lib/ticket-analysis";
import type { ViewMode } from "@/lib/view-mode";
import {
  type AnyPgColumn,
  type PgTableExtraConfigValue,
  bigint,
  boolean,
  check,
  cidr,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
const publicId = () => uuid("public_id").notNull().defaultRandom().unique();
const ref = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true });
const now = (name: string) => at(name).notNull().defaultNow();

const TYPES = sql.raw("('incident', 'bug', 'service_request', 'improvement')");
const ROLES = sql.raw("('admin', 'agent', 'member', 'customer_admin', 'customer')");
const NOTIFICATION_KINDS = sql.raw(
  "('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', " +
    "'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', " +
    "'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', " +
    "'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing')",
);

// ── A. 계정·권한 ────────────────────────────────────────────────

export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    publicId: publicId(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Seoul"),
    waitingReminderDays: integer("waiting_reminder_days").notNull().default(7),
    waitingCloseDays: integer("waiting_close_days").notNull().default(14),
    reopenRequestDays: integer("reopen_request_days").notNull().default(14),
    requestConfigVersion: integer("request_config_version").notNull().default(1),
    createdAt: now("created_at"),
  },
  () => [
    check("organizations_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("organizations_timezone_ck", sql`char_length(timezone) BETWEEN 1 AND 50`),
    check("organizations_reminder_ck", sql`waiting_reminder_days BETWEEN 1 AND 60`),
    check("organizations_close_ck", sql`waiting_close_days BETWEEN 2 AND 90 AND waiting_close_days > waiting_reminder_days`),
    check("organizations_reopen_ck", sql`reopen_request_days BETWEEN 1 AND 90`),
  ],
);

export const customers = pgTable(
  "customers",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    aiTriageEnabled: boolean("ai_triage_enabled").notNull().default(false),
    waitingCloseDays: integer("waiting_close_days"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("customers_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("customers_close_ck", sql`waiting_close_days BETWEEN 2 AND 90`),
    unique("customers_org_id_key").on(t.organizationId, t.id),
    unique("customers_org_name_key").on(t.organizationId, t.name),
  ],
);

export const users = pgTable(
  "users",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(true),
    image: text("image"),
    name: text("name").notNull(),
    isServiceAccount: boolean("is_service_account").notNull().default(false),
    role: text("role").$type<Role>().notNull(),
    customerId: ref("customer_id"),
    allCustomers: boolean("all_customers").notNull().default(false),
    status: text("status").$type<"active" | "inactive">().notNull().default("active"),
    /** 화면 보기 모드(코드·상태 정의서 24.3). 권한에는 쓰지 않는다. */
    viewMode: text("view_mode").$type<ViewMode>().notNull().default("workspace"),
    passwordChangedAt: now("password_changed_at"),
    lastLoginAt: at("last_login_at"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("users_email_ck", sql`char_length(email) BETWEEN 3 AND 254`),
    check("users_name_ck", sql`char_length(name) BETWEEN 1 AND 50`),
    check("users_role_ck", sql`role IN ${ROLES}`),
    check("users_view_mode_ck", sql`view_mode IN ('workspace', 'personal')`),
    check("users_status_ck", sql`status IN ('active', 'inactive')`),
    unique("users_org_id_key").on(t.organizationId, t.id),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    check("users_customer_role_ck", sql`(role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)`),
    check("users_all_customers_ck", sql`NOT all_customers OR role = 'agent'`),
    check("users_service_ck", sql`is_service_account = (email LIKE 'svc-%@service.invalid')`),
    check("users_service_role_ck", sql`NOT is_service_account OR role <> 'admin'`),
    uniqueIndex("users_email_key").on(sql`lower(${t.email})`),
    index("users_customer_idx").on(t.customerId).where(sql`customer_id IS NOT NULL`),
  ],
);

export const teams = pgTable(
  "teams",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: now("created_at"),
  },
  (t) => [
    check("teams_name_ck", sql`char_length(name) BETWEEN 1 AND 50`),
    unique("teams_org_id_key").on(t.organizationId, t.id),
    unique("teams_org_name_key").on(t.organizationId, t.name),
  ],
);

export const teamMembers = pgTable(
  "team_members",
  {
    organizationId: ref("organization_id").notNull(),
    teamId: ref("team_id").notNull(),
    userId: ref("user_id").notNull(),
    addedAt: now("added_at"),
    addedBy: ref("added_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
    foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    index("team_members_user_idx").on(t.userId),
  ],
);

export const agentCustomerAccess = pgTable(
  "agent_customer_access",
  {
    organizationId: ref("organization_id").notNull(),
    userId: ref("user_id").notNull(),
    customerId: ref("customer_id").notNull(),
    grantedAt: now("granted_at"),
    grantedBy: ref("granted_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.customerId] }),
    foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    index("agent_customer_access_customer_idx").on(t.customerId),
  ],
);

// 아래 네 테이블은 인증 라이브러리(Better Auth)가 읽고 쓴다.

export const userAccounts = pgTable(
  "user_accounts",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id").notNull(),
    password: text("password").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("user_accounts_provider_ck", sql`provider_id = 'credential'`),
    unique("user_accounts_provider_account_key").on(t.providerId, t.accountId),
  ],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    id: id(),
    token: text("token").notNull().unique(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    lastSeenAt: now("last_seen_at"),
    reauthAt: at("reauth_at"),
  },
  (t) => [index("user_sessions_user_idx").on(t.userId)],
);

export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

export const loginThrottles = pgTable(
  "login_throttles",
  {
    scope: text("scope").$type<"account" | "source" | "account_source">().notNull(),
    keyHash: text("key_hash").notNull(),
    failedCount: integer("failed_count").notNull().default(0),
    lastFailedAt: now("last_failed_at"),
    nextAllowedAt: at("next_allowed_at"),
    lockedUntil: at("locked_until"),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.keyHash] }),
    check("login_throttles_scope_ck", sql`scope IN ('account', 'source', 'account_source')`),
    check("login_throttles_count_ck", sql`failed_count >= 0`),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    email: text("email").notNull(),
    role: text("role").$type<Role>().notNull(),
    customerId: ref("customer_id"),
    teamId: ref("team_id"),
    tokenNonce: text("token_nonce").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
    invitedBy: ref("invited_by")
      .notNull()
      .references(() => users.id),
    acceptedAt: at("accepted_at"),
    acceptedUserId: ref("accepted_user_id").references(() => users.id),
    revokedAt: at("revoked_at"),
  },
  (t) => [
    check("invitations_email_ck", sql`char_length(email) BETWEEN 3 AND 254`),
    check("invitations_role_ck", sql`role IN ${ROLES}`),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
    check("invitations_customer_role_ck", sql`(role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)`),
    check("invitations_team_ck", sql`team_id IS NULL OR role IN ('admin', 'agent')`),
    check("invitations_accept_ck", sql`(accepted_at IS NULL) = (accepted_user_id IS NULL)`),
    check("invitations_end_ck", sql`accepted_at IS NULL OR revoked_at IS NULL`),
    uniqueIndex("invitations_open_email_key")
      .on(sql`lower(${t.email})`)
      .where(sql`accepted_at IS NULL AND revoked_at IS NULL`),
  ],
);

export const passwordResets = pgTable(
  "password_resets",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    tokenNonce: text("token_nonce").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
    usedAt: at("used_at"),
    revokedAt: at("revoked_at"),
  },
  (t) => [uniqueIndex("password_resets_open_user_key").on(t.userId).where(sql`used_at IS NULL AND revoked_at IS NULL`)],
);

// ── B. 접수 ─────────────────────────────────────────────────────

export const serviceSubtypes = pgTable(
  "service_subtypes",
  {
    id: id(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    check("service_subtypes_code_ck", sql`code ~ '^[a-z][a-z0-9_]{1,29}$'`),
    check("service_subtypes_name_ck", sql`char_length(name) BETWEEN 1 AND 50`),
    unique("service_subtypes_org_id_key").on(t.organizationId, t.id),
    unique("service_subtypes_org_code_key").on(t.organizationId, t.code),
  ],
);

export const requestForms = pgTable(
  "request_forms",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    customerId: ref("customer_id"),
    fixedType: text("fixed_type").$type<TicketType>(),
    isActive: boolean("is_active").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: now("created_at"),
    createdBy: ref("created_by").references(() => users.id),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("request_forms_slug_ck", sql`slug ~ '^[a-z0-9][a-z0-9-]{2,49}$'`),
    check("request_forms_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("request_forms_type_ck", sql`fixed_type IN ${TYPES}`),
    check("request_forms_version_ck", sql`version >= 1`),
    unique("request_forms_org_id_key").on(t.organizationId, t.id),
    unique("request_forms_org_customer_id_key").on(t.organizationId, t.customerId, t.id),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    description: text("description"),
    goal: text("goal"),
    targetDate: date("target_date"),
    qaDate: date("qa_date"),
    releaseDate: date("release_date"),
    version: integer("version").notNull().default(1),
    repositoryId: ref("repository_id").references((): AnyPgColumn => githubRepositories.id),
    githubProjectId: text("github_project_id"),
    issueImportMode: text("issue_import_mode").$type<"off" | "label" | "milestone">().notNull().default("off"),
    issueImportValue: text("issue_import_value"),
    /** 이 프로젝트에서 쓸 Jira 프로젝트 키(코드·상태 정의서 22.2). 비면 환경 값 MCP_JIRA_PROJECTS 를 본다. */
    jiraKeys: text("jira_keys").array().notNull().default(sql`'{}'::text[]`),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("projects_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("projects_github_project_ck", sql`char_length(github_project_id) BETWEEN 1 AND 100`),
    check("projects_import_ck", sql`issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR char_length(issue_import_value) BETWEEN 1 AND 100)`),
    check("projects_description_ck", sql`char_length(description) <= 2000`),
    check("projects_goal_ck", sql`char_length(goal) <= 500`),
    check("projects_version_ck", sql`version >= 1`),
    check("projects_jira_keys_ck", sql`cardinality(jira_keys) <= 20`),
    unique("projects_org_id_key").on(t.organizationId, t.id),
    // 같은 조직의 활성 프로젝트는 이름이 겹치지 않는다. 서비스의 사전 확인 사이에 끼어든 요청도 여기서 막는다.
    uniqueIndex("projects_org_name_key").on(t.organizationId, t.name).where(sql`is_active`),
  ],
);

export const customerProjects = pgTable(
  "customer_projects",
  {
    organizationId: ref("organization_id").notNull(),
    customerId: ref("customer_id").notNull(),
    projectId: ref("project_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.customerId, t.projectId] }),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
  ],
);

export const widgets = pgTable(
  "widgets",
  {
    id: id(),
    publicKey: text("public_key")
      .notNull()
      .default(sql`('pk_' || gen_random_uuid()::text)`)
      .unique(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: ref("project_id").notNull().unique(),
    customerId: ref("customer_id").notNull(),
    formId: ref("form_id").notNull(),
    allowedOrigins: text("allowed_origins")
      .array()
      .notNull()
      .default(sql`'{}'`),
    isActive: boolean("is_active").notNull().default(false),
    version: integer("version").notNull().default(1),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("widgets_version_ck", sql`version >= 1`),
    unique("widgets_org_id_key").on(t.organizationId, t.id),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    foreignKey({
      columns: [t.organizationId, t.customerId, t.formId],
      foreignColumns: [requestForms.organizationId, requestForms.customerId, requestForms.id],
    }),
    check("widgets_active_origins_ck", sql`NOT is_active OR cardinality(allowed_origins) > 0`),
    check("widgets_origins_null_ck", sql`array_position(allowed_origins, NULL) IS NULL`),
  ],
);

export const ticketCounters = pgTable(
  "ticket_counters",
  {
    organizationId: ref("organization_id")
      .primaryKey()
      .references(() => organizations.id),
    lastNumber: integer("last_number").notNull().default(0),
  },
  () => [check("ticket_counters_number_ck", sql`last_number >= 0`)],
);

export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    number: integer("number").notNull(),
    customerId: ref("customer_id"),
    projectId: ref("project_id"),
    channel: text("channel").$type<Channel>().notNull(),
    formId: ref("form_id"),
    type: text("type").$type<TicketType>().notNull(),
    intakeType: text("intake_type").$type<TicketType>().notNull(),
    subtypeId: ref("subtype_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    environment: text("environment"),
    reproSteps: text("repro_steps"),
    expectedResult: text("expected_result"),
    doneCriteria: text("done_criteria"),
    status: text("status").$type<TicketStatus>().notNull().default("new"),
    version: integer("version").notNull().default(1),
    requesterUserId: ref("requester_user_id"),
    requesterContact: text("requester_contact").$type<"account" | "email" | "none">().notNull(),
    replyEmail: text("reply_email"),
    replyTokenHash: text("reply_token_hash").unique("tickets_reply_token_key"),
    urgency: text("urgency").$type<Urgency>().notNull().default("medium"),
    impact: text("impact").$type<Impact>().notNull().default("medium"),
    priority: text("priority").$type<Priority>().notNull().default("p3"),
    teamId: ref("team_id"),
    assigneeUserId: ref("assignee_user_id"),
    cycleId: ref("cycle_id"),
    taskId: ref("task_id"),
    firstAssignedAt: at("first_assigned_at"),
    intakeReviewedAt: at("intake_reviewed_at"),
    startedAt: at("started_at"),
    firstResponseAt: at("first_response_at"),
    resolvedAt: at("resolved_at"),
    closedAt: at("closed_at"),
    closeReason: text("close_reason").$type<CloseReason>(),
    waitingSince: at("waiting_since"),
    waitingSeconds: integer("waiting_seconds").notNull().default(0),
    reminderSentAt: at("reminder_sent_at"),
    timeSpentMinutes: integer("time_spent_minutes").notNull().default(0),
    estimatedMinutes: integer("estimated_minutes"),
    changeSetVersion: integer("change_set_version").notNull().default(0),
    releasedVersion: text("released_version"),
    reopenCount: integer("reopen_count").notNull().default(0),
    reopenRequestedAt: at("reopen_requested_at"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t): PgTableExtraConfigValue[] => [
    check("tickets_number_ck", sql`number >= 1`),
    check("tickets_urgency_ck", sql`urgency IN ('low', 'medium', 'high', 'critical')`),
    check("tickets_impact_ck", sql`impact IN ('low', 'medium', 'high')`),
    check("tickets_priority_ck", sql`priority IN ('p1', 'p2', 'p3', 'p4')`),
    check("tickets_close_reason_ck", sql`close_reason IN ('confirmed', 'staff_closed', 'no_response')`),
    check("tickets_closed_ck", sql`(status = 'closed') = (closed_at IS NOT NULL AND close_reason IS NOT NULL)`),
    check("tickets_resolved_ck", sql`status NOT IN ('resolved', 'closed') OR resolved_at IS NOT NULL OR close_reason = 'no_response'`),
    check("tickets_waiting_ck", sql`(status = 'waiting_for_requester') = (waiting_since IS NOT NULL)`),
    check("tickets_counts_ck", sql`waiting_seconds >= 0 AND time_spent_minutes >= 0 AND reopen_count >= 0 AND change_set_version >= 0`),
    check("tickets_estimated_minutes_ck", sql`${t.estimatedMinutes} > 0`),
    check("tickets_released_version_ck", sql`char_length(released_version) BETWEEN 1 AND 100`),
    check("tickets_cycle_ck", sql`cycle_id IS NULL OR project_id IS NOT NULL`),
    check("tickets_task_ck", sql`task_id IS NULL OR project_id IS NOT NULL`),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
    foreignKey({ columns: [t.organizationId, t.assigneeUserId], foreignColumns: [users.organizationId, users.id] }),
    foreignKey({ columns: [t.projectId, t.cycleId], foreignColumns: [cycles.projectId, cycles.id] }),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [tasks.projectId, tasks.id] }),
    index("tickets_assignee_idx").on(t.assigneeUserId).where(sql`assignee_user_id IS NOT NULL AND status NOT IN ('resolved', 'closed')`),
    index("tickets_open_idx").on(t.organizationId, t.createdAt).where(sql`status NOT IN ('resolved', 'closed')`),
    index("tickets_intake_pending_idx").on(t.organizationId, t.createdAt).where(sql`intake_reviewed_at IS NULL AND status NOT IN ('resolved', 'closed')`),
    index("tickets_waiting_idx").on(t.waitingSince).where(sql`status = 'waiting_for_requester'`),
    index("tickets_created_idx").on(t.organizationId, t.createdAt),
    index("tickets_resolved_idx").on(t.organizationId, t.resolvedAt).where(sql`resolved_at IS NOT NULL`),
    // 해결 뒤 무응답 종료 대상을 워커가 찾는다(코드·상태 정의서 18.3).
    index("tickets_resolved_sweep_idx").on(t.resolvedAt).where(sql`status = 'resolved'`),
    check("tickets_channel_values_ck", sql`channel IN ('portal', 'public_form', 'widget', 'email', 'api', 'monitoring')`),
    check("tickets_type_ck", sql`type IN ${TYPES}`),
    check("tickets_intake_type_ck", sql`intake_type IN ${TYPES}`),
    check("tickets_title_ck", sql`char_length(title) BETWEEN 1 AND 200`),
    check("tickets_body_ck", sql`char_length(body) BETWEEN 1 AND 20000`),
    check("tickets_environment_ck", sql`char_length(environment) <= 2000`),
    check("tickets_repro_ck", sql`char_length(repro_steps) <= 5000`),
    check("tickets_expected_ck", sql`char_length(expected_result) <= 2000`),
    check("tickets_done_ck", sql`char_length(done_criteria) <= 2000`),
    check("tickets_status_ck", sql`status IN ('new', 'in_progress', 'waiting_for_requester', 'resolved', 'closed')`),
    check("tickets_version_ck", sql`version >= 1`),
    check("tickets_contact_values_ck", sql`requester_contact IN ('account', 'email', 'none')`),
    check("tickets_reply_email_ck", sql`char_length(reply_email) BETWEEN 3 AND 254`),
    unique("tickets_org_number_key").on(t.organizationId, t.number),
    unique("tickets_org_id_key").on(t.organizationId, t.id),
    unique("tickets_project_id_key").on(t.projectId, t.id),
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    foreignKey({ columns: [t.organizationId, t.formId], foreignColumns: [requestForms.organizationId, requestForms.id] }),
    foreignKey({
      columns: [t.organizationId, t.subtypeId],
      foreignColumns: [serviceSubtypes.organizationId, serviceSubtypes.id],
    }),
    foreignKey({ columns: [t.organizationId, t.requesterUserId], foreignColumns: [users.organizationId, users.id] }),
    check("tickets_subtype_ck", sql`(type = 'service_request') = (subtype_id IS NOT NULL)`),
    check(
      "tickets_contact_ck",
      sql`(requester_contact = 'account' AND requester_user_id IS NOT NULL AND reply_email IS NULL) OR
    (requester_contact = 'email'   AND requester_user_id IS NULL     AND reply_email IS NOT NULL) OR
    (requester_contact = 'none'    AND requester_user_id IS NULL     AND reply_email IS NULL)`,
    ),
    check(
      "tickets_channel_ck",
      sql`(channel = 'portal'      AND requester_contact = 'account') OR
    (channel = 'api'         AND requester_contact = 'account') OR
    (channel = 'public_form' AND requester_contact = 'email' AND form_id IS NOT NULL) OR
    (channel = 'widget'      AND customer_id IS NOT NULL AND form_id IS NOT NULL AND requester_contact IN ('email', 'none')) OR
    (channel = 'email'       AND requester_contact IN ('account', 'email')) OR
    (channel = 'monitoring'  AND requester_contact = 'none')`,
    ),
    index("tickets_requester_idx")
      .on(t.requesterUserId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`requester_user_id IS NOT NULL`),
    index("tickets_customer_idx").on(t.customerId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`customer_id IS NOT NULL`),
    index("tickets_org_updated_idx").on(t.organizationId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index("tickets_project_idx").on(t.projectId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`project_id IS NOT NULL`),
  ],
);

export const ticketParticipants = pgTable(
  "ticket_participants",
  {
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").$type<"requester" | "participant">().notNull(),
    addedAt: now("added_at"),
    addedBy: ref("added_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.userId] }),
    check("ticket_participants_role_ck", sql`role IN ('requester', 'participant')`),
    index("ticket_participants_user_idx").on(t.userId),
    uniqueIndex("ticket_participants_requester_key").on(t.ticketId).where(sql`role = 'requester'`),
  ],
);

export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: id(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: text("kind").$type<TicketEventKind>().notNull(),
    isPublic: boolean("is_public").notNull(),
    actorUserId: ref("actor_user_id").references(() => users.id),
    detail: jsonb("detail")
      .notNull()
      .default(sql`'{}'::jsonb`),
    occurredAt: now("occurred_at"),
  },
  (t) => [
    check(
      "ticket_events_kind_ck",
      sql`kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked',
                   'relation_added', 'relation_removed', 'disposition_recorded', 'approval_requested', 'approval_decided')`,
    ),
    index("ticket_events_ticket_idx").on(t.ticketId, t.occurredAt, t.id),
  ],
);

export const submissions = pgTable(
  "submissions",
  {
    id: id(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    formId: ref("form_id"),
    userId: ref("user_id"),
    widgetId: ref("widget_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    ticketId: ref("ticket_id").notNull().unique(),
    createdAt: now("created_at"),
  },
  (t) => [
    check("submissions_key_ck", sql`char_length(idempotency_key) BETWEEN 8 AND 100`),
    foreignKey({ columns: [t.organizationId, t.ticketId], foreignColumns: [tickets.organizationId, tickets.id] }),
    foreignKey({ columns: [t.organizationId, t.widgetId], foreignColumns: [widgets.organizationId, widgets.id] }),
    foreignKey({ columns: [t.organizationId, t.formId], foreignColumns: [requestForms.organizationId, requestForms.id] }),
    foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("submissions_scope_ck", sql`num_nonnulls(form_id, user_id, widget_id) = 1`),
    uniqueIndex("submissions_form_key").on(t.formId, t.idempotencyKey).where(sql`form_id IS NOT NULL`),
    uniqueIndex("submissions_user_key").on(t.userId, t.idempotencyKey).where(sql`user_id IS NOT NULL`),
    uniqueIndex("submissions_widget_key").on(t.widgetId, t.idempotencyKey).where(sql`widget_id IS NOT NULL`),
  ],
);

export const uploads = pgTable(
  "uploads",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    formId: ref("form_id").references(() => requestForms.id),
    uploaderUserId: ref("uploader_user_id").references(() => users.id),
    claimHash: text("claim_hash"),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull().unique(),
    status: text("status").$type<"pending" | "attached" | "expired">().notNull().default("pending"),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
  },
  (t) => [
    check("uploads_file_name_ck", sql`char_length(file_name) BETWEEN 1 AND 255`),
    check("uploads_content_type_ck", sql`char_length(content_type) BETWEEN 1 AND 100`),
    check("uploads_size_ck", sql`size_bytes BETWEEN 1 AND 10485760`),
    check("uploads_status_ck", sql`status IN ('pending', 'attached', 'expired')`),
    check(
      "uploads_scope_ck",
      sql`(form_id IS NOT NULL AND uploader_user_id IS NULL AND claim_hash IS NOT NULL) OR
    (form_id IS NULL AND uploader_user_id IS NOT NULL AND claim_hash IS NULL)`,
    ),
    index("uploads_expiry_idx").on(t.expiresAt).where(sql`status = 'pending'`),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    uploadId: ref("upload_id")
      .notNull()
      .unique()
      .references(() => uploads.id),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull().unique(),
    storageEtag: text("storage_etag").notNull(),
    visibility: text("visibility").$type<"public" | "internal">().notNull().default("public"),
    messageId: ref("message_id").references(() => ticketMessages.id),
    createdAt: now("created_at"),
    createdBy: ref("created_by").references(() => users.id),
  },
  (t) => [
    check("attachments_file_name_ck", sql`char_length(file_name) BETWEEN 1 AND 255`),
    check("attachments_size_ck", sql`size_bytes >= 1`),
    check("attachments_etag_ck", sql`char_length(storage_etag) BETWEEN 1 AND 200`),
    check("attachments_visibility_ck", sql`visibility IN ('public', 'internal')`),
    index("attachments_ticket_idx").on(t.ticketId),
    index("attachments_message_idx").on(t.messageId).where(sql`message_id IS NOT NULL`),
  ],
);

export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    scope: text("scope").$type<RateScope>().notNull(),
    keyHash: text("key_hash").notNull(),
    windowStart: at("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.keyHash, t.windowStart] }),
    check(
      "rate_limit_buckets_scope_ck",
      sql`scope IN ('public_form_source', 'public_form', 'widget_source', 'widget_project', 'auth_source', 'password_reset_account', 'api_token',
                                     'public_upload_source', 'public_upload_form', 'public_read_source')`,
    ),
    check("rate_limit_buckets_count_ck", sql`count >= 0`),
    index("rate_limit_buckets_window_idx").on(t.windowStart),
  ],
);

// ── I. 연동 ─────────────────────────────────────────────────────

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id").notNull(),
    userId: ref("user_id").notNull(),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: text("scopes").array().$type<TokenScope[]>().notNull(),
    allowMcp: boolean("allow_mcp").notNull().default(true),
    expiresAt: at("expires_at").notNull(),
    createdAt: now("created_at"),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    lastUsedAt: at("last_used_at"),
    lastUsedVia: text("last_used_via").$type<"api" | "mcp">(),
    revokedAt: at("revoked_at"),
    revokedBy: ref("revoked_by").references(() => users.id),
    revokeReason: text("revoke_reason").$type<TokenRevokeReason>(),
    allowedCidrs: cidr("allowed_cidrs").array(),
  },
  (t) => [
    check("api_tokens_name_ck", sql`char_length(name) BETWEEN 1 AND 50`),
    check("api_tokens_prefix_ck", sql`char_length(token_prefix) = 12`),
    check(
      "api_tokens_scopes_ck",
      sql`cardinality(scopes) >= 1 AND
                     scopes <@ ARRAY['tickets:read', 'tickets:write', 'notes:write', 'projects:read', 'projects:write']`,
    ),
    check("api_tokens_via_ck", sql`last_used_via IN ('api', 'mcp')`),
    check(
      "api_tokens_reason_values_ck",
      sql`revoke_reason IN ('manual', 'role_changed', 'deactivated', 'admin_recovered')`,
    ),
    foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    check("api_tokens_expiry_ck", sql`expires_at > created_at`),
    check("api_tokens_revoke_ck", sql`(revoked_at IS NULL) = (revoke_reason IS NULL)`),
    index("api_tokens_user_idx").on(t.userId).where(sql`revoked_at IS NULL`),
  ],
);

// ── H. 감사·발송 ────────────────────────────────────────────────

export const mailDeliveries = pgTable(
  "mail_deliveries",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").$type<MailKind>().notNull(),
    toEmail: text("to_email").notNull(),
    invitationId: ref("invitation_id").references(() => invitations.id),
    passwordResetId: ref("password_reset_id").references(() => passwordResets.id),
    ticketId: ref("ticket_id").references(() => tickets.id),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    status: text("status").$type<"queued" | "sent" | "failed">().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: now("created_at"),
    sentAt: at("sent_at"),
    /** 발송을 시도 중인 워커가 잡은 시각. 시도가 끝나면(성공·실패) 비운다. 잡힌 동안에는 다른 작업이 같은 발송을 보내지 않는다. */
    claimedAt: at("claimed_at"),
  },
  (t) => [
    check("mail_deliveries_kind_ck", sql`kind IN ('invitation', 'password_reset', 'admin_notice', 'ticket_notice')`),
    check("mail_deliveries_email_ck", sql`char_length(to_email) BETWEEN 3 AND 254`),
    check("mail_deliveries_status_ck", sql`status IN ('queued', 'sent', 'failed')`),
    check("mail_deliveries_attempts_ck", sql`attempts >= 0`),
    check("mail_deliveries_error_ck", sql`char_length(last_error) <= 500`),
    check(
      "mail_deliveries_target_ck",
      sql`(kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'admin_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NULL AND detail IS NOT NULL) OR
    (kind = 'ticket_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NOT NULL AND detail IS NOT NULL)`,
    ),
    check("mail_deliveries_sent_ck", sql`(status = 'sent') = (sent_at IS NOT NULL)`),
    index("mail_deliveries_status_idx").on(t.status, t.createdAt).where(sql`status <> 'sent'`),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id").references(() => organizations.id),
    occurredAt: now("occurred_at"),
    actorUserId: ref("actor_user_id").references(() => users.id),
    via: text("via").$type<Via>().notNull().default("web"),
    apiTokenId: ref("api_token_id").references(() => apiTokens.id),
    action: text("action").notNull(),
    targetType: text("target_type").$type<AuditTarget>().notNull(),
    targetId: text("target_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
    requestId: text("request_id"),
  },
  (t) => [
    check("audit_logs_via_values_ck", sql`via IN ('web', 'api', 'mcp', 'system')`),
    check("audit_logs_action_ck", sql`char_length(action) BETWEEN 3 AND 60`),
    check(
      "audit_logs_target_ck",
      sql`target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel', 'work_channel', 'service_connection')`,
    ),
    check("audit_logs_reason_ck", sql`char_length(reason) BETWEEN 1 AND 500`),
    check("audit_logs_via_ck", sql`(via IN ('api', 'mcp')) = (api_token_id IS NOT NULL)`),
    index("audit_logs_org_time_idx").on(t.organizationId, t.occurredAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index("audit_logs_target_idx").on(t.targetType, t.targetId, t.occurredAt.desc().nullsFirst()),
  ],
);

export const securityEvents = pgTable(
  "security_events",
  {
    id: id(),
    organizationId: ref("organization_id").references(() => organizations.id),
    occurredAt: now("occurred_at"),
    kind: text("kind").$type<SecurityEventKind>().notNull(),
    userId: ref("user_id").references(() => users.id),
    apiTokenId: ref("api_token_id").references(() => apiTokens.id),
    accountKeyHash: text("account_key_hash"),
    sourceKeyHash: text("source_key_hash"),
    detail: jsonb("detail"),
  },
  (t) => [
    check(
      "security_events_kind_ck",
      sql`kind IN ('login_failed', 'reauth_failed',
                                                 'token_rejected', 'token_scope_denied', 'token_action_denied',
                                                 'token_source_denied', 'out_of_scope_access')`,
    ),
    index("security_events_time_idx").on(t.occurredAt.desc().nullsFirst()),
    index("security_events_token_idx").on(t.apiTokenId, t.occurredAt.desc().nullsFirst()).where(sql`api_token_id IS NOT NULL`),
  ],
);

// ── 운영 기반 ───────────────────────────────────────────────────

export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  buildId: text("build_id").notNull(),
  lastSeenAt: now("last_seen_at"),
});

// ── C. 티켓 운영 (M2) ───────────────────────────────────────────

export const ticketMessages = pgTable(
  "ticket_messages",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    authorUserId: ref("author_user_id").references(() => users.id),
    visibility: text("visibility").$type<"public" | "internal">().notNull(),
    purpose: text("purpose").$type<MessagePurpose>().notNull(),
    body: text("body").notNull(),
    via: text("via").$type<MessageVia>().notNull().default("web"),
    createdAt: now("created_at"),
  },
  (t) => [
    check("ticket_messages_visibility_ck", sql`visibility IN ('public', 'internal')`),
    check(
      "ticket_messages_purpose_ck",
      sql`purpose IN ('reply', 'note', 'waiting', 'resolution', 'reopen', 'reopen_request', 'system')`,
    ),
    check("ticket_messages_note_ck", sql`(purpose = 'note') = (visibility = 'internal')`),
    check("ticket_messages_body_ck", sql`char_length(body) BETWEEN 1 AND 20000`),
    check("ticket_messages_via_ck", sql`via IN ('web', 'api', 'mcp', 'system', 'email')`),
    index("ticket_messages_ticket_idx").on(t.ticketId, t.createdAt, t.id),
  ],
);

export const messageMentions = pgTable(
  "message_mentions",
  {
    messageId: ref("message_id")
      .notNull()
      .references(() => ticketMessages.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index("message_mentions_user_idx").on(t.userId)],
);

export const replyDrafts = pgTable(
  "reply_drafts",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    body: text("body").notNull(),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    apiTokenId: ref("api_token_id").references(() => apiTokens.id),
    status: text("status").$type<"pending" | "approved" | "discarded">().notNull().default("pending"),
    decidedBy: ref("decided_by").references(() => users.id),
    decidedAt: at("decided_at"),
    messageId: ref("message_id").references(() => ticketMessages.id),
    createdAt: now("created_at"),
  },
  (t) => [
    check("reply_drafts_body_ck", sql`char_length(body) BETWEEN 1 AND 20000`),
    check("reply_drafts_status_ck", sql`status IN ('pending', 'approved', 'discarded')`),
    check("reply_drafts_decided_ck", sql`(status = 'pending') = (decided_at IS NULL) AND (status = 'pending') = (decided_by IS NULL)`),
    check("reply_drafts_message_ck", sql`(status = 'approved') = (message_id IS NOT NULL)`),
    index("reply_drafts_pending_idx").on(t.ticketId).where(sql`status = 'pending'`),
  ],
);

export const timeEntries = pgTable(
  "time_entries",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    workDate: date("work_date").notNull(),
    minutes: integer("minutes").notNull(),
    phase: text("phase").$type<TicketWorkPhase>(),
    note: text("note").notNull(),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
    voidedAt: at("voided_at"),
    voidedBy: ref("voided_by").references(() => users.id),
  },
  (t) => [
    check("time_entries_minutes_ck", sql`minutes BETWEEN 1 AND 1440`),
    check("time_entries_phase_ck", sql`phase IN ('analysis', 'implementation', 'verification', 'deployment', 'other')`),
    check("time_entries_note_ck", sql`char_length(note) BETWEEN 1 AND 500`),
    check("time_entries_void_ck", sql`(voided_at IS NULL) = (voided_by IS NULL)`),
    index("time_entries_ticket_idx").on(t.ticketId, t.workDate),
  ],
);

export const assignmentRules = pgTable(
  "assignment_rules",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: ref("project_id"),
    ticketType: text("ticket_type").$type<TicketType>(),
    teamId: ref("team_id").notNull(),
    assigneeUserId: ref("assignee_user_id"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("assignment_rules_type_ck", sql`ticket_type IN ${TYPES}`),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
    foreignKey({ columns: [t.organizationId, t.assigneeUserId], foreignColumns: [users.organizationId, users.id] }),
    unique("assignment_rules_match_key").on(t.organizationId, t.projectId, t.ticketType).nullsNotDistinct(),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").$type<NotificationKind>().notNull(),
    ticketId: ref("ticket_id").references(() => tickets.id),
    taskId: ref("task_id").references(() => tasks.id),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull(),
    createdAt: now("created_at"),
    readAt: at("read_at"),
  },
  (t) => [
    check("notifications_kind_ck", sql`kind IN ${NOTIFICATION_KINDS}`),
    index("notifications_user_idx").on(t.userId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index("notifications_unread_idx").on(t.userId).where(sql`read_at IS NULL`),
  ],
);

export const notificationSettings = pgTable(
  "notification_settings",
  {
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").$type<NotificationKind>().notNull(),
    email: boolean("email").notNull(),
    updatedAt: now("updated_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind] }), check("notification_settings_kind_ck", sql`kind IN ${NOTIFICATION_KINDS}`)],
);

/** 티켓 접수 밖의 계정 요청(답변·메모, 초안, 작업 등록)에 쓰는 제출 키. 같은 키로 다시 오면 처음 결과를 준다. */
export const requestKeys = pgTable(
  "request_keys",
  {
    id: id(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    messageId: ref("message_id").references(() => ticketMessages.id),
    draftId: ref("draft_id").references(() => replyDrafts.id),
    taskId: ref("task_id").references(() => tasks.id),
    createdAt: now("created_at"),
  },
  (t) => [
    check("request_keys_key_ck", sql`char_length(idempotency_key) BETWEEN 8 AND 100`),
    check("request_keys_result_ck", sql`num_nonnulls(message_id, draft_id, task_id) = 1`),
    unique("request_keys_user_key").on(t.userId, t.idempotencyKey),
  ],
);

// ── D. 프로젝트 (M2) ────────────────────────────────────────────

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: ref("project_id")
      .notNull()
      .references(() => projects.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").$type<"owner" | "member">().notNull(),
    addedAt: now("added_at"),
    addedBy: ref("added_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    check("project_members_role_ck", sql`role IN ('owner', 'member')`),
    index("project_members_user_idx").on(t.userId),
  ],
);

export const cycles = pgTable(
  "cycles",
  {
    id: id(),
    publicId: publicId(),
    projectId: ref("project_id")
      .notNull()
      .references(() => projects.id),
    number: integer("number").notNull(),
    status: text("status").$type<"open" | "completed">().notNull().default("open"),
    scopeConfirmedAt: at("scope_confirmed_at"),
    scopeConfirmedBy: ref("scope_confirmed_by").references(() => users.id),
    scopeReason: text("scope_reason"),
    startedAt: now("started_at"),
    completedAt: at("completed_at"),
    completedBy: ref("completed_by").references(() => users.id),
    releaseRecordId: ref("release_record_id").references((): AnyPgColumn => deploymentRecords.id),
    releaseSetBy: ref("release_set_by").references(() => users.id),
    releaseSetAt: at("release_set_at"),
  },
  (t) => [
    check("cycles_number_ck", sql`number >= 1`),
    check("cycles_release_ck", sql`(release_record_id IS NULL) = (release_set_by IS NULL) AND (release_record_id IS NULL) = (release_set_at IS NULL)`),
    check("cycles_status_ck", sql`status IN ('open', 'completed')`),
    check("cycles_completed_ck", sql`(status = 'completed') = (completed_at IS NOT NULL)`),
    check("cycles_scope_ck", sql`(scope_confirmed_at IS NULL) = (scope_reason IS NULL)`),
    check("cycles_reason_ck", sql`char_length(scope_reason) BETWEEN 1 AND 500`),
    unique("cycles_project_number_key").on(t.projectId, t.number),
    unique("cycles_project_id_key").on(t.projectId, t.id),
    uniqueIndex("cycles_open_key").on(t.projectId).where(sql`status = 'open'`),
  ],
);

export const stageConfirmations = pgTable(
  "stage_confirmations",
  {
    id: id(),
    cycleId: ref("cycle_id")
      .notNull()
      .references(() => cycles.id),
    stage: text("stage").$type<"qa" | "release" | "notice">().notNull(),
    reason: text("reason").notNull(),
    confirmedBy: ref("confirmed_by")
      .notNull()
      .references(() => users.id),
    confirmedAt: now("confirmed_at"),
  },
  (t) => [
    check("stage_confirmations_stage_ck", sql`stage IN ('qa', 'release', 'notice')`),
    check("stage_confirmations_reason_ck", sql`char_length(reason) BETWEEN 1 AND 500`),
    unique("stage_confirmations_cycle_stage_key").on(t.cycleId, t.stage),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    publicId: publicId(),
    projectId: ref("project_id")
      .notNull()
      .references(() => projects.id),
    cycleId: ref("cycle_id"),
    parentTicketId: ref("parent_ticket_id"),
    predecessorId: ref("predecessor_id"),
    title: text("title").notNull(),
    description: text("description"),
    assigneeUserId: ref("assignee_user_id").references(() => users.id),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    status: text("status").$type<TaskStatus>().notNull().default("todo"),
    progress: integer("progress").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t): PgTableExtraConfigValue[] => [
    check("tasks_title_ck", sql`char_length(title) BETWEEN 1 AND 200`),
    check("tasks_description_ck", sql`char_length(description) <= 5000`),
    check("tasks_status_ck", sql`status IN ('todo', 'in_progress', 'done')`),
    check("tasks_progress_ck", sql`progress BETWEEN 0 AND 100 AND (status <> 'done' OR progress = 100)`),
    check("tasks_dates_ck", sql`due_date >= start_date`),
    check("tasks_version_ck", sql`version >= 1`),
    check("tasks_predecessor_ck", sql`${t.predecessorId} <> ${t.id}`),
    unique("tasks_project_id_key").on(t.projectId, t.id),
    foreignKey({ columns: [t.projectId, t.cycleId], foreignColumns: [cycles.projectId, cycles.id] }),
    foreignKey({ columns: [t.projectId, t.predecessorId], foreignColumns: [t.projectId, t.id] }),
    foreignKey({ columns: [t.projectId, t.parentTicketId], foreignColumns: [tickets.projectId, tickets.id] }),
    index("tasks_parent_ticket_idx").on(t.parentTicketId).where(sql`parent_ticket_id IS NOT NULL`),
    index("tasks_project_idx").on(t.projectId, t.status),
  ],
);

// ── E. GitHub 연동 (M3) ─────────────────────────────────────────

const ghId = (name: string) => bigint(name, { mode: "number" });

export const githubInstallations = pgTable(
  "github_installations",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    installationId: ghId("installation_id").notNull().unique(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type").$type<"Organization" | "User">().notNull(),
    status: text("status").$type<"active" | "suspended" | "removed">().notNull().default("active"),
    settingsVersion: integer("settings_version").notNull().default(1),
    connectedBy: ref("connected_by")
      .notNull()
      .references(() => users.id),
    connectedAt: now("connected_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("github_installations_login_ck", sql`char_length(account_login) BETWEEN 1 AND 100`),
    check("github_installations_type_ck", sql`account_type IN ('Organization', 'User')`),
    check("github_installations_status_ck", sql`status IN ('active', 'suspended', 'removed')`),
    uniqueIndex("github_installations_active_key").on(t.organizationId).where(sql`status <> 'removed'`),
  ],
);

export const githubSetupStates = pgTable(
  "github_setup_states",
  {
    id: id(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
    stateHash: text("state_hash").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    usedAt: at("used_at"),
  },
  () => [check("github_setup_states_hash_ck", sql`char_length(state_hash) = 64`)],
);

export const githubRepositories = pgTable(
  "github_repositories",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    installationRef: ref("installation_ref")
      .notNull()
      .references(() => githubInstallations.id),
    repoId: ghId("repo_id").notNull(),
    fullName: text("full_name").notNull(),
    isPrivate: boolean("is_private").notNull(),
    accessible: boolean("accessible").notNull().default(true),
    allowed: boolean("allowed").notNull().default(false),
    syncedAt: now("synced_at"),
  },
  (t) => [
    check("github_repositories_name_ck", sql`char_length(full_name) BETWEEN 3 AND 200`),
    unique("github_repositories_installation_repo_key").on(t.installationRef, t.repoId),
    unique("github_repositories_org_id_key").on(t.organizationId, t.id),
  ],
);

export const transferPreviews = pgTable(
  "transfer_previews",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    repositoryId: ref("repository_id")
      .notNull()
      .references(() => githubRepositories.id),
    ticketVersion: integer("ticket_version").notNull(),
    triageRunId: ref("triage_run_id").references((): AnyPgColumn => triageRuns.id),
    routingReason: text("routing_reason"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    expiresAt: at("expires_at").notNull(),
  },
  () => [
    check("transfer_previews_title_ck", sql`char_length(title) BETWEEN 1 AND 256`),
    check("transfer_previews_body_ck", sql`char_length(body) BETWEEN 1 AND 65536`),
  ],
);

export const githubTransfers = pgTable(
  "github_transfers",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    repositoryId: ref("repository_id")
      .notNull()
      .references(() => githubRepositories.id),
    status: text("status").$type<TransferStatus>().notNull().default("queued"),
    marker: text("marker").notNull().unique(),
    requestKey: text("request_key").notNull(),
    triageRunId: ref("triage_run_id").references((): AnyPgColumn => triageRuns.id),
    routingReason: text("routing_reason"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: at("last_attempt_at"),
    errorKind: text("error_kind").$type<TransferError>(),
    errorMessage: text("error_message"),
    reconciledAt: at("reconciled_at"),
    reconcileCandidates: integer("reconcile_candidates"),
    issueNumber: integer("issue_number"),
    issueUrl: text("issue_url"),
    issueState: text("issue_state").$type<"open" | "closed">(),
    issueStateReason: text("issue_state_reason"),
    issueSyncedAt: at("issue_synced_at"),
    linkKind: text("link_kind").$type<"created" | "reconciled" | "manual">(),
    linkedAt: at("linked_at"),
    unlinkedAt: at("unlinked_at"),
    decidedBy: ref("decided_by").references(() => users.id),
    decisionReason: text("decision_reason"),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("github_transfers_status_ck", sql`status IN ('queued', 'in_progress', 'linked', 'not_created', 'needs_review', 'unlinked')`),
    check("github_transfers_error_ck", sql`error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')`),
    check("github_transfers_link_ck", sql`link_kind IN ('created', 'reconciled', 'manual')`),
    check("github_transfers_linked_ck", sql`status NOT IN ('linked', 'unlinked') OR (issue_number IS NOT NULL AND issue_url IS NOT NULL AND linked_at IS NOT NULL)`),
    check("github_transfers_title_ck", sql`char_length(title) BETWEEN 1 AND 256`),
    check("github_transfers_body_ck", sql`char_length(body) BETWEEN 1 AND 65536`),
    check("github_transfers_message_ck", sql`char_length(error_message) <= 500 AND char_length(decision_reason) <= 500`),
    uniqueIndex("github_transfers_active_key").on(t.ticketId, t.repositoryId).where(sql`status IN ('queued', 'in_progress', 'linked', 'needs_review')`),
    uniqueIndex("github_transfers_issue_key").on(t.repositoryId, t.issueNumber).where(sql`status = 'linked'`),
    index("github_transfers_ticket_idx").on(t.ticketId),
    // 처리 도중 멈춘 이관을 워커가 찾는다(코드·상태 정의서 10.1).
    index("github_transfers_in_progress_idx").on(t.lastAttemptAt).where(sql`status = 'in_progress'`),
  ],
);

export const pullRequestLinks = pgTable(
  "pull_request_links",
  {
    id: id(),
    transferId: ref("transfer_id")
      .notNull()
      .references(() => githubTransfers.id),
    prNumber: integer("pr_number").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    state: text("state").$type<"open" | "closed" | "merged">().notNull(),
    draft: boolean("draft").notNull().default(false),
    mergedAt: at("merged_at"),
    mergeCommitSha: text("merge_commit_sha"),
    excludedAt: at("excluded_at"),
    excludedBy: ref("excluded_by").references(() => users.id),
    excludeReason: text("exclude_reason"),
    syncedAt: now("synced_at"),
  },
  (t) => [
    check("pull_request_links_state_ck", sql`state IN ('open', 'closed', 'merged')`),
    check("pull_request_links_merged_ck", sql`(state = 'merged') = (merged_at IS NOT NULL)`),
    check("pull_request_links_excluded_ck", sql`(excluded_at IS NULL) = (exclude_reason IS NULL) AND (excluded_at IS NULL) = (excluded_by IS NULL)`),
    check("pull_request_links_reason_ck", sql`char_length(exclude_reason) BETWEEN 1 AND 500`),
    check("pull_request_links_sha_ck", sql`merge_commit_sha ~ '^[0-9a-f]{40}$'`),
    unique("pull_request_links_transfer_pr_key").on(t.transferId, t.prNumber),
  ],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    deliveryId: text("delivery_id").notNull().unique(),
    event: text("event").notNull(),
    action: text("action"),
    installationId: ghId("installation_id"),
    repoId: ghId("repo_id"),
    subject: jsonb("subject").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<"received" | "processed" | "ignored" | "failed">().notNull().default("received"),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    receivedAt: now("received_at"),
    processedAt: at("processed_at"),
  },
  (t) => [
    check("webhook_deliveries_status_ck", sql`status IN ('received', 'processed', 'ignored', 'failed')`),
    check("webhook_deliveries_id_ck", sql`char_length(delivery_id) BETWEEN 1 AND 100`),
    index("webhook_deliveries_received_idx").on(t.receivedAt),
  ],
);

// ── M4 QA·운영 반영 확인 ───────────────────────────────────────

export const changeSetRefs = pgTable(
  "change_set_refs",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: text("kind").$type<"commit" | "release">().notNull(),
    reference: text("reference").notNull(),
    reason: text("reason").notNull(),
    repositoryId: ref("repository_id")
      .notNull()
      .references((): AnyPgColumn => githubRepositories.id),
    addedBy: ref("added_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
  },
  (t) => [
    check("change_set_refs_kind_ck", sql`kind IN ('commit', 'release')`),
    check("change_set_refs_reference_ck", sql`char_length(reference) BETWEEN 1 AND 200 AND (kind <> 'commit' OR reference ~ '^[0-9a-f]{7,40}$')`),
    check("change_set_refs_reason_ck", sql`char_length(reason) BETWEEN 1 AND 500`),
    index("change_set_refs_ticket_idx").on(t.ticketId),
  ],
);

type SnapshotRepo = { id: string; fullName: string };
/** QA 시점 변경 집합. v0.26 부터 항목마다 저장소가 있다(그 전 기록에는 없다). */
export type ChangeSetSnapshot = {
  pullRequests: { number: number; mergeCommitSha: string | null; repository?: SnapshotRepo }[];
  refs: { kind: string; reference: string; repository?: SnapshotRepo }[];
};

export const qaResults = pgTable(
  "qa_results",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    changeSetVersion: integer("change_set_version").notNull(),
    changeSet: jsonb("change_set").$type<ChangeSetSnapshot>().notNull(),
    result: text("result").$type<"passed" | "failed">().notNull(),
    evidenceUrl: text("evidence_url"),
    note: text("note").notNull(),
    recordedBy: ref("recorded_by")
      .notNull()
      .references(() => users.id),
    recordedAt: now("recorded_at"),
  },
  (t) => [
    check("qa_results_result_ck", sql`result IN ('passed', 'failed')`),
    check("qa_results_note_ck", sql`char_length(note) BETWEEN 1 AND 2000`),
    check("qa_results_url_ck", sql`char_length(evidence_url) <= 500`),
    index("qa_results_ticket_idx").on(t.ticketId, t.recordedAt),
  ],
);

export const deployVerifications = pgTable(
  "deploy_verifications",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    qaResultId: ref("qa_result_id")
      .notNull()
      .references(() => qaResults.id),
    source: text("source").$type<"manual" | "deployment">().notNull(),
    versionRef: text("version_ref").notNull(),
    verifiedAt: at("verified_at").notNull(),
    result: text("result").$type<"success" | "failed">().notNull(),
    evidence: text("evidence").notNull(),
    reason: text("reason").notNull(),
    recordedBy: ref("recorded_by")
      .notNull()
      .references(() => users.id),
    deploymentRecordId: ref("deployment_record_id").references((): AnyPgColumn => deploymentRecords.id),
    repositoryId: ref("repository_id")
      .notNull()
      .references((): AnyPgColumn => githubRepositories.id),
    createdAt: now("created_at"),
  },
  (t) => [
    foreignKey({ columns: [t.deploymentRecordId, t.repositoryId], foreignColumns: [deploymentRecords.id, deploymentRecords.repositoryId] }),
    check("deploy_verifications_source_ck", sql`source IN ('manual', 'deployment')`),
    check("deploy_verifications_record_ck", sql`(source = 'deployment') = (deployment_record_id IS NOT NULL)`),
    check("deploy_verifications_result_ck", sql`result IN ('success', 'failed')`),
    check("deploy_verifications_version_ck", sql`char_length(version_ref) BETWEEN 1 AND 100`),
    check("deploy_verifications_text_ck", sql`char_length(evidence) BETWEEN 1 AND 500 AND char_length(reason) BETWEEN 1 AND 500`),
    index("deploy_verifications_ticket_idx").on(t.ticketId, t.createdAt),
  ],
);

// ── M5 AI 분류 추천 ─────────────────────────────────────────────

export type TriageRedactions = { email: number; phone: number; rrn: number; card: number; secret: number };

export const triageRuns = pgTable(
  "triage_runs",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    runKey: text("run_key").notNull(),
    status: text("status").$type<"queued" | "running" | "succeeded" | "failed">().notNull().default("queued"),
    model: text("model"),
    recommendedType: text("recommended_type").$type<TicketType>(),
    recommendedTeamId: ref("recommended_team_id").references(() => teams.id),
    confidence: numeric("confidence", { precision: 3, scale: 2, mode: "number" }),
    rationale: text("rationale"),
    analysis: jsonb("analysis").$type<TicketAnalysis>(),
    redactions: jsonb("redactions").$type<TriageRedactions>().notNull().default({ email: 0, phone: 0, rrn: 0, card: 0, secret: 0 }),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    requestedBy: ref("requested_by").references(() => users.id),
    createdAt: now("created_at"),
    finishedAt: at("finished_at"),
  },
  (t) => [
    check("triage_runs_status_ck", sql`status IN ('queued', 'running', 'succeeded', 'failed')`),
    check("triage_runs_type_ck", sql`recommended_type IN ('incident', 'bug', 'service_request', 'improvement')`),
    check("triage_runs_result_ck", sql`status <> 'succeeded' OR (recommended_type IS NOT NULL AND confidence IS NOT NULL)`),
    check("triage_runs_confidence_ck", sql`confidence BETWEEN 0 AND 1`),
    check("triage_runs_text_ck", sql`char_length(run_key) BETWEEN 1 AND 100 AND char_length(rationale) <= 500 AND char_length(error) <= 500 AND char_length(model) <= 60`),
    unique("triage_runs_ticket_key").on(t.ticketId, t.runKey),
    index("triage_runs_created_idx").on(t.createdAt),
  ],
);

export const triageDecisions = pgTable(
  "triage_decisions",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    runId: ref("run_id").references(() => triageRuns.id),
    action: text("action").$type<"accept" | "modify">().notNull(),
    beforeType: text("before_type").$type<TicketType>().notNull(),
    afterType: text("after_type").$type<TicketType>().notNull(),
    beforeTeamId: ref("before_team_id").references(() => teams.id),
    afterTeamId: ref("after_team_id").references(() => teams.id),
    reason: text("reason").notNull(),
    decidedBy: ref("decided_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
  },
  (t) => [
    check("triage_decisions_action_ck", sql`action IN ('accept', 'modify')`),
    check("triage_decisions_accept_ck", sql`action <> 'accept' OR run_id IS NOT NULL`),
    check("triage_decisions_reason_ck", sql`char_length(reason) BETWEEN 1 AND 500`),
    index("triage_decisions_ticket_idx").on(t.ticketId),
  ],
);

// ── M6 이메일 접수·회신 ─────────────────────────────────────────

export type InboundStatus = "received" | "ticket_created" | "reply_added" | "held" | "ignored";
export type HoldReason = "auth_failed" | "no_reference" | "token_invalid" | "token_expired" | "ticket_closed" | "sender_mismatch" | "sender_not_allowed" | "rate_limited";
export type InboundAttachment = { name: string; contentType: string; size: number };

export const mailboxes = pgTable(
  "mailboxes",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    address: text("address").notNull().unique("mailboxes_address_key"),
    customerId: ref("customer_id"),
    acceptGuests: boolean("accept_guests").notNull().default(false),
    secretVersion: integer("secret_version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    check("mailboxes_address_ck", sql`char_length(address) BETWEEN 3 AND 254 AND address = lower(address)`),
    check("mailboxes_secret_version_ck", sql`secret_version >= 1`),
    index("mailboxes_org_idx").on(t.organizationId),
  ],
);

export const inboundMails = pgTable(
  "inbound_mails",
  {
    id: id(),
    publicId: publicId(),
    mailboxId: ref("mailbox_id")
      .notNull()
      .references(() => mailboxes.id),
    messageId: text("message_id").notNull(),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    replyTokenHash: text("reply_token_hash"),
    inReplyTo: text("in_reply_to"),
    authResult: text("auth_result").$type<"pass" | "fail" | "none">().notNull(),
    autoKind: text("auto_kind").$type<"auto_reply" | "bounce" | "bulk">(),
    attachments: jsonb("attachments").$type<InboundAttachment[]>().notNull().default([]),
    status: text("status").$type<InboundStatus>().notNull().default("received"),
    holdReason: text("hold_reason").$type<HoldReason>(),
    ticketId: ref("ticket_id").references(() => tickets.id),
    ticketMessageId: ref("ticket_message_id").references(() => ticketMessages.id),
    attempts: integer("attempts").notNull().default(0),
    reviewedBy: ref("reviewed_by").references(() => users.id),
    reviewedAt: at("reviewed_at"),
    reviewNote: text("review_note"),
    receivedAt: now("received_at"),
    processedAt: at("processed_at"),
  },
  (t) => [
    unique("inbound_mails_mailbox_message_key").on(t.mailboxId, t.messageId),
    check("inbound_mails_status_ck", sql`status IN ('received', 'ticket_created', 'reply_added', 'held', 'ignored')`),
    check(
      "inbound_mails_hold_ck",
      sql`(status = 'held') = (hold_reason IS NOT NULL) AND (hold_reason IS NULL OR hold_reason IN ('auth_failed', 'no_reference', 'token_invalid', 'token_expired', 'ticket_closed', 'sender_mismatch', 'sender_not_allowed', 'rate_limited'))`,
    ),
    check("inbound_mails_auth_ck", sql`auth_result IN ('pass', 'fail', 'none')`),
    check("inbound_mails_auto_ck", sql`auto_kind IN ('auto_reply', 'bounce', 'bulk')`),
    check(
      "inbound_mails_text_ck",
      sql`char_length(message_id) BETWEEN 1 AND 500 AND char_length(from_email) BETWEEN 3 AND 254 AND char_length(from_name) <= 200 AND char_length(subject) BETWEEN 1 AND 500 AND char_length(body) <= 20000 AND char_length(in_reply_to) <= 500 AND char_length(review_note) <= 500`,
    ),
    index("inbound_mails_status_idx").on(t.status, t.receivedAt),
    index("inbound_mails_from_idx").on(t.mailboxId, t.fromEmail, t.receivedAt),
  ],
);

// ── M7 SLA ─────────────────────────────────────────────────────

export type BusinessHours = { start: string; end: string }[][];
export type SlaTargets = Record<"p1" | "p2" | "p3" | "p4", { response: number; resolution: number }>;

export const businessCalendars = pgTable(
  "business_calendars",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Seoul"),
    hours: jsonb("hours").$type<BusinessHours>().notNull(),
    version: integer("version").notNull().default(1),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("business_calendars_org_name_key").on(t.organizationId, t.name),
    check("business_calendars_name_ck", sql`char_length(name) BETWEEN 1 AND 100 AND char_length(timezone) BETWEEN 1 AND 50`),
    check("business_calendars_hours_ck", sql`jsonb_typeof(hours) = 'array' AND jsonb_array_length(hours) = 7`),
  ],
);

export const calendarHolidays = pgTable(
  "calendar_holidays",
  {
    calendarId: ref("calendar_id")
      .notNull()
      .references(() => businessCalendars.id),
    holidayDate: date("holiday_date").notNull(),
    name: text("name").notNull(),
  },
  (t) => [primaryKey({ columns: [t.calendarId, t.holidayDate] }), check("calendar_holidays_name_ck", sql`char_length(name) BETWEEN 1 AND 100`)],
);

export const slaPolicies = pgTable(
  "sla_policies",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    customerId: ref("customer_id"),
    calendarId: ref("calendar_id")
      .notNull()
      .references(() => businessCalendars.id),
    targets: jsonb("targets").$type<SlaTargets>().notNull(),
    warnPercent: integer("warn_percent").notNull().default(80),
    pauseOnWaiting: boolean("pause_on_waiting").notNull().default(true),
    escalationTeamId: ref("escalation_team_id").references(() => teams.id),
    escalationUserId: ref("escalation_user_id").references(() => users.id),
    isActive: boolean("is_active").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    check("sla_policies_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("sla_policies_warn_ck", sql`warn_percent BETWEEN 50 AND 95`),
    uniqueIndex("sla_policies_scope_key")
      .on(t.organizationId, sql`coalesce(${t.customerId}, 0)`)
      .where(sql`is_active`),
  ],
);

export const ticketDeadlines = pgTable(
  "ticket_deadlines",
  {
    id: id(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: text("kind").$type<"response" | "resolution">().notNull(),
    policyId: ref("policy_id")
      .notNull()
      .references(() => slaPolicies.id),
    policyVersion: integer("policy_version").notNull(),
    targetMinutes: integer("target_minutes").notNull(),
    startedAt: at("started_at").notNull(),
    pausedMinutes: integer("paused_minutes").notNull().default(0),
    pausedAt: at("paused_at"),
    warnAt: at("warn_at").notNull(),
    dueAt: at("due_at").notNull(),
    metAt: at("met_at"),
    warnedAt: at("warned_at"),
    breachedAt: at("breached_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("ticket_deadlines_ticket_kind_key").on(t.ticketId, t.kind),
    check("ticket_deadlines_kind_ck", sql`kind IN ('response', 'resolution')`),
    check("ticket_deadlines_minutes_ck", sql`target_minutes > 0 AND paused_minutes >= 0`),
    check("ticket_deadlines_order_ck", sql`warn_at <= due_at`),
    index("ticket_deadlines_open_idx").on(t.dueAt).where(sql`met_at IS NULL AND paused_at IS NULL`),
  ],
);

// ── M8 GitHub Projects·CI·배포, 작업 이슈 ───────────────────────

export const projectItems = pgTable(
  "project_items",
  {
    id: id(),
    transferId: ref("transfer_id")
      .notNull()
      .references(() => githubTransfers.id),
    githubProjectId: text("github_project_id").notNull(),
    status: text("status").$type<"queued" | "registered" | "failed">().notNull().default("queued"),
    itemId: text("item_id"),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    registeredAt: at("registered_at"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("project_items_transfer_project_key").on(t.transferId, t.githubProjectId),
    check("project_items_status_ck", sql`status IN ('queued', 'registered', 'failed') AND (status <> 'registered' OR item_id IS NOT NULL)`),
    check("project_items_text_ck", sql`char_length(github_project_id) BETWEEN 1 AND 100 AND char_length(item_id) <= 100 AND char_length(error_message) <= 500`),
  ],
);

export const checkRuns = pgTable(
  "check_runs",
  {
    id: id(),
    repositoryId: ref("repository_id")
      .notNull()
      .references(() => githubRepositories.id),
    checkRunId: bigint("check_run_id", { mode: "number" }).notNull(),
    headSha: text("head_sha").notNull(),
    name: text("name").notNull(),
    status: text("status").$type<"queued" | "in_progress" | "completed">().notNull(),
    conclusion: text("conclusion"),
    url: text("url"),
    prNumbers: jsonb("pr_numbers").$type<number[]>().notNull().default([]),
    eventAt: at("event_at").notNull(),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("check_runs_repo_run_key").on(t.repositoryId, t.checkRunId),
    check("check_runs_status_ck", sql`status IN ('queued', 'in_progress', 'completed')`),
    check("check_runs_text_ck", sql`char_length(head_sha) BETWEEN 1 AND 64 AND char_length(name) BETWEEN 1 AND 200 AND char_length(conclusion) <= 30 AND char_length(url) <= 500`),
  ],
);

export type DeploymentKind = "release" | "deployment" | "rollback" | "approval";
export type DeploymentResult = "published" | "success" | "failure" | "approved" | "rejected";

export const deploymentRecords = pgTable(
  "deployment_records",
  {
    id: id(),
    publicId: publicId(),
    repositoryId: ref("repository_id")
      .notNull()
      .references(() => githubRepositories.id),
    externalId: text("external_id").notNull(),
    kind: text("kind").$type<DeploymentKind>().notNull(),
    githubDeploymentId: bigint("github_deployment_id", { mode: "number" }),
    deploymentRef: text("deployment_ref"),
    releaseVersion: text("release_version"),
    environment: text("environment"),
    isProduction: boolean("is_production").notNull().default(false),
    result: text("result").$type<DeploymentResult>().notNull(),
    commitSha: text("commit_sha"),
    url: text("url"),
    occurredAt: at("occurred_at").notNull(),
    rolledBackAt: at("rolled_back_at"),
    rolledBackById: ref("rolled_back_by_id").references((): AnyPgColumn => deploymentRecords.id),
    createdAt: now("created_at"),
  },
  (t) => [
    unique("deployment_records_repo_external_key").on(t.repositoryId, t.externalId),
    unique("deployment_records_id_repo_key").on(t.id, t.repositoryId),
    check("deployment_records_kind_ck", sql`kind IN ('release', 'deployment', 'rollback', 'approval')`),
    check(
      "deployment_records_result_ck",
      sql`(kind = 'release' AND result = 'published') OR (kind IN ('deployment', 'rollback') AND result IN ('success', 'failure')) OR (kind = 'approval' AND result IN ('approved', 'rejected'))`,
    ),
    check("deployment_records_rollback_ck", sql`(rolled_back_at IS NULL) = (rolled_back_by_id IS NULL)`),
    check("deployment_records_ref_ck", sql`char_length(deployment_ref) BETWEEN 1 AND 255`),
    check(
      "deployment_records_text_ck",
      sql`char_length(external_id) BETWEEN 1 AND 100 AND char_length(release_version) <= 100 AND char_length(environment) <= 100 AND char_length(commit_sha) <= 64 AND char_length(url) <= 500`,
    ),
    index("deployment_records_repo_time_idx").on(t.repositoryId, t.occurredAt.desc(), t.id.desc()),
  ],
);

export const deploymentTicketLinks = pgTable(
  "deployment_ticket_links",
  {
    deploymentRecordId: ref("deployment_record_id")
      .notNull()
      .references(() => deploymentRecords.id),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
  },
  (t) => [primaryKey({ columns: [t.deploymentRecordId, t.ticketId] }), index("deployment_ticket_links_ticket_idx").on(t.ticketId)],
);

export const githubAccounts = pgTable(
  "github_accounts",
  {
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    login: text("login").notNull(),
    userId: ref("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.login] }),
    unique("github_accounts_org_user_key").on(t.organizationId, t.userId),
    check("github_accounts_login_ck", sql`char_length(login) BETWEEN 1 AND 100 AND login = lower(login)`),
  ],
);

export type TaskIssueStatus = "queued" | "in_progress" | "linked" | "needs_review" | "not_created" | "disconnected";

export const taskIssueLinks = pgTable(
  "task_issue_links",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    taskId: ref("task_id")
      .notNull()
      .references(() => tasks.id),
    repositoryId: ref("repository_id")
      .notNull()
      .references(() => githubRepositories.id),
    origin: text("origin").$type<"created" | "imported">().notNull(),
    status: text("status").$type<TaskIssueStatus>().notNull().default("queued"),
    marker: text("marker").notNull().unique(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    issueNumber: integer("issue_number"),
    issueUrl: text("issue_url"),
    issueState: text("issue_state").$type<"open" | "closed">(),
    assigneeLogin: text("assignee_login"),
    syncPausedReason: text("sync_paused_reason"),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: at("last_attempt_at"),
    errorKind: text("error_kind").$type<TransferError>(),
    errorMessage: text("error_message"),
    syncedAt: at("synced_at"),
    decidedBy: ref("decided_by").references(() => users.id),
    decisionReason: text("decision_reason"),
    createdBy: ref("created_by").references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("task_issue_links_origin_ck", sql`origin IN ('created', 'imported')`),
    check("task_issue_links_status_ck", sql`status IN ('queued', 'in_progress', 'linked', 'needs_review', 'not_created', 'disconnected')`),
    check("task_issue_links_linked_ck", sql`status <> 'linked' OR issue_number IS NOT NULL`),
    check("task_issue_links_error_ck", sql`error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')`),
    check(
      "task_issue_links_text_ck",
      sql`char_length(title) BETWEEN 1 AND 256 AND char_length(body) <= 20000 AND char_length(marker) <= 100 AND char_length(issue_url) <= 500
          AND char_length(assignee_login) <= 100 AND char_length(sync_paused_reason) <= 200 AND char_length(error_message) <= 500 AND char_length(decision_reason) <= 500`,
    ),
    uniqueIndex("task_issue_links_active_key").on(t.taskId).where(sql`status IN ('queued', 'in_progress', 'linked', 'needs_review')`),
    uniqueIndex("task_issue_links_issue_key").on(t.repositoryId, t.issueNumber).where(sql`status = 'linked'`),
    index("task_issue_links_in_progress_idx").on(t.lastAttemptAt).where(sql`status = 'in_progress'`),
  ],
);

// ── M9 운영 장애·문제·지식 문서(테이블 정의서 16장) ──────────────

export type MonitoringResult = "accepted" | "duplicate" | "rejected" | "auth_failed";
export type MonitoringOutcome = "ticket_created" | "grouped" | "resolved" | "ignored";
export type Severity = "critical" | "major" | "minor" | "info";
export type ProblemStatus = "pending" | "investigating" | "known_error" | "resolved";
export type ArticleAudience = "public" | "internal";
export type ArticleStatus = "draft" | "in_review" | "published";

export const monitoringSources = pgTable(
  "monitoring_sources",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    customerId: ref("customer_id"),
    projectId: ref("project_id").references(() => projects.id),
    services: jsonb("services").$type<string[]>().notNull(),
    secretVersion: integer("secret_version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    lastReceivedAt: at("last_received_at"),
    lastResult: text("last_result").$type<MonitoringResult>(),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    unique("monitoring_sources_org_name_key").on(t.organizationId, t.name),
    check("monitoring_sources_name_ck", sql`char_length(name) BETWEEN 1 AND 100`),
    check("monitoring_sources_services_ck", sql`jsonb_typeof(services) = 'array' AND jsonb_array_length(services) BETWEEN 1 AND 20`),
    check("monitoring_sources_secret_version_ck", sql`secret_version >= 1`),
    check("monitoring_sources_result_ck", sql`last_result IN ('accepted', 'duplicate', 'rejected', 'auth_failed')`),
  ],
);

export const monitoringAlerts = pgTable(
  "monitoring_alerts",
  {
    id: id(),
    sourceId: ref("source_id")
      .notNull()
      .references(() => monitoringSources.id),
    alertKey: text("alert_key").notNull(),
    service: text("service").notNull(),
    environment: text("environment").notNull(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id)
      .unique("monitoring_alerts_ticket_key"),
    eventCount: integer("event_count").notNull().default(1),
    firstAt: at("first_at").notNull(),
    lastAt: at("last_at").notNull(),
    resolvedAt: at("resolved_at"),
  },
  (t) => [
    check("monitoring_alerts_count_ck", sql`event_count >= 1 AND last_at >= first_at`),
    index("monitoring_alerts_key_idx").on(t.sourceId, t.alertKey, t.service, t.environment),
  ],
);

export const monitoringEvents = pgTable(
  "monitoring_events",
  {
    id: id(),
    publicId: publicId(),
    sourceId: ref("source_id")
      .notNull()
      .references(() => monitoringSources.id),
    externalId: text("external_id").notNull(),
    status: text("status").$type<"firing" | "resolved">().notNull(),
    alertKey: text("alert_key").notNull(),
    service: text("service").notNull(),
    environment: text("environment").notNull(),
    severity: text("severity").$type<Severity>(),
    title: text("title").notNull(),
    summary: text("summary"),
    url: text("url"),
    occurredAt: at("occurred_at").notNull(),
    outcome: text("outcome").$type<MonitoringOutcome>().notNull(),
    alertId: ref("alert_id").references(() => monitoringAlerts.id),
    receivedAt: now("received_at"),
  },
  (t) => [
    unique("monitoring_events_source_external_key").on(t.sourceId, t.externalId),
    check("monitoring_events_status_ck", sql`status IN ('firing', 'resolved')`),
    check("monitoring_events_severity_ck", sql`severity IN ('critical', 'major', 'minor', 'info')`),
    check("monitoring_events_outcome_ck", sql`outcome IN ('ticket_created', 'grouped', 'resolved', 'ignored')`),
    check("monitoring_events_alert_ck", sql`(outcome = 'ignored') OR (alert_id IS NOT NULL)`),
    check(
      "monitoring_events_text_ck",
      sql`char_length(external_id) BETWEEN 1 AND 200 AND char_length(alert_key) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100
          AND char_length(environment) BETWEEN 1 AND 50 AND char_length(title) BETWEEN 1 AND 200 AND char_length(summary) <= 5000 AND char_length(url) <= 2000`,
    ),
    index("monitoring_events_source_idx").on(t.sourceId, t.receivedAt),
  ],
);

export const problems = pgTable(
  "problems",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    service: text("service").notNull(),
    symptom: text("symptom").notNull(),
    cause: text("cause"),
    status: text("status").$type<ProblemStatus>().notNull().default("pending"),
    ownerUserId: ref("owner_user_id").references(() => users.id),
    resolvedAt: at("resolved_at"),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("problems_org_number_key").on(t.organizationId, t.number),
    check("problems_status_ck", sql`status IN ('pending', 'investigating', 'known_error', 'resolved')`),
    check("problems_cause_ck", sql`status NOT IN ('known_error', 'resolved') OR cause IS NOT NULL`),
    check("problems_resolved_ck", sql`(status = 'resolved') = (resolved_at IS NOT NULL)`),
    check(
      "problems_text_ck",
      sql`char_length(title) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100 AND char_length(symptom) BETWEEN 1 AND 10000 AND char_length(cause) BETWEEN 1 AND 10000`,
    ),
    index("problems_org_updated_idx").on(t.organizationId, t.updatedAt),
  ],
);

export const problemTickets = pgTable(
  "problem_tickets",
  {
    problemId: ref("problem_id")
      .notNull()
      .references(() => problems.id),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    linkedBy: ref("linked_by")
      .notNull()
      .references(() => users.id),
    linkedAt: now("linked_at"),
  },
  (t) => [primaryKey({ columns: [t.problemId, t.ticketId] }), index("problem_tickets_ticket_idx").on(t.ticketId)],
);

export const problemTasks = pgTable(
  "problem_tasks",
  {
    problemId: ref("problem_id")
      .notNull()
      .references(() => problems.id),
    taskId: ref("task_id")
      .notNull()
      .references(() => tasks.id),
    linkedBy: ref("linked_by")
      .notNull()
      .references(() => users.id),
    linkedAt: now("linked_at"),
  },
  (t) => [primaryKey({ columns: [t.problemId, t.taskId] }), index("problem_tasks_task_idx").on(t.taskId)],
);

export const knowledgeArticles = pgTable(
  "knowledge_articles",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    audience: text("audience").$type<ArticleAudience>().notNull(),
    status: text("status").$type<ArticleStatus>().notNull().default("draft"),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: ref("updated_by")
      .notNull()
      .references(() => users.id),
    submittedAt: at("submitted_at"),
    publishedBy: ref("published_by").references(() => users.id),
    publishedAt: at("published_at"),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    unique("knowledge_articles_org_slug_key").on(t.organizationId, t.slug),
    check("knowledge_articles_audience_ck", sql`audience IN ('public', 'internal')`),
    check("knowledge_articles_status_ck", sql`status IN ('draft', 'in_review', 'published')`),
    check("knowledge_articles_review_ck", sql`status <> 'in_review' OR submitted_at IS NOT NULL`),
    check("knowledge_articles_published_ck", sql`status <> 'published' OR (published_by IS NOT NULL AND published_at IS NOT NULL)`),
    check(
      "knowledge_articles_text_ck",
      sql`slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 80 AND char_length(title) BETWEEN 1 AND 200 AND char_length(body) BETWEEN 1 AND 50000`,
    ),
    index("knowledge_articles_org_updated_idx").on(t.organizationId, t.updatedAt),
  ],
);

export const knowledgeLinks = pgTable(
  "knowledge_links",
  {
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    articleId: ref("article_id")
      .notNull()
      .references(() => knowledgeArticles.id),
    linkedBy: ref("linked_by")
      .notNull()
      .references(() => users.id),
    linkedAt: now("linked_at"),
  },
  (t) => [primaryKey({ columns: [t.ticketId, t.articleId] }), index("knowledge_links_article_idx").on(t.articleId)],
);

// ── M10 양식 설정·저장 보기(테이블 정의서 17장) ────────────────────

export type TypeVisibility = "public" | "portal" | "staff";

export const requestTypeSettings = pgTable(
  "request_type_settings",
  {
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    ticketType: text("ticket_type").$type<TicketType>().notNull(),
    isActive: boolean("is_active").notNull().default(true),
    visibility: text("visibility").$type<TypeVisibility>().notNull().default("public"),
    requiredFields: jsonb("required_fields").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    conditionalFields: jsonb("conditional_fields").$type<RequestFieldRule[]>().notNull().default(sql`'[]'::jsonb`),
    updatedBy: ref("updated_by").references(() => users.id),
    updatedAt: now("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.ticketType] }),
    check("request_type_settings_type_ck", sql`ticket_type IN ('incident', 'bug', 'service_request', 'improvement')`),
    check("request_type_settings_visibility_ck", sql`visibility IN ('public', 'portal', 'staff')`),
    check("request_type_settings_required_ck", sql`jsonb_typeof(required_fields) = 'array'`),
  ],
);

export const ticketSatisfaction = pgTable("ticket_satisfaction", {
  ticketId: ref("ticket_id").notNull().references(() => tickets.id),
  reopenCount: integer("reopen_count").notNull(),
  submittedBy: ref("submitted_by").notNull().references(() => users.id),
  rating: integer("rating").notNull(),
  comment: text("comment"),
  createdAt: now("created_at"),
}, (t) => [
  primaryKey({ columns: [t.ticketId, t.reopenCount] }),
  check("ticket_satisfaction_rating_ck", sql`${t.rating} BETWEEN 1 AND 5`),
  check("ticket_satisfaction_comment_ck", sql`char_length(${t.comment}) <= 1000`),
]);

export const projectAutomationRuns = pgTable("project_automation_runs", {
  ticketId: ref("ticket_id").notNull().references(() => tickets.id),
  event: text("event").notNull(),
  revision: text("revision").notNull(),
  createdAt: now("created_at"),
}, (t) => [primaryKey({ columns: [t.ticketId, t.event, t.revision] })]);

export const ticketReleaseUpdates = pgTable("ticket_release_updates", {
  ticketId: ref("ticket_id").notNull().references(() => tickets.id),
  changeSetVersion: integer("change_set_version").notNull(),
  versionName: text("version_name").notNull(),
  summary: text("summary").notNull(),
  verifiedAt: at("verified_at").notNull(),
  publishedAt: now("published_at"),
  publishedBy: ref("published_by").notNull().references(() => users.id),
  deploymentIds: ref("deployment_ids").array().notNull(),
}, (t) => [
  primaryKey({ columns: [t.ticketId, t.changeSetVersion] }),
  index("ticket_release_updates_published_idx").on(t.ticketId, t.publishedAt.desc()),
  check("ticket_release_updates_text_ck", sql`char_length(version_name) BETWEEN 1 AND 100 AND char_length(summary) BETWEEN 1 AND 2000`),
]);

export const opsAutomationRules = pgTable("ops_automation_rules", {
  id: id(),
  publicId: publicId(),
  organizationId: ref("organization_id").notNull().references(() => organizations.id),
  projectId: ref("project_id").references(() => projects.id),
  recipientId: ref("recipient_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  trigger: text("trigger").$type<"sla_unassigned" | "ready_for_qa">().notNull(),
  isActive: boolean("is_active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: now("created_at"),
}, (t) => [
  index("ops_automation_rules_org_idx").on(t.organizationId),
  check("ops_automation_rules_trigger_ck", sql`trigger IN ('sla_unassigned', 'ready_for_qa')`),
  check("ops_automation_rules_name_ck", sql`char_length(name) BETWEEN 1 AND 80`),
]);

export const opsAutomationRuns = pgTable("ops_automation_runs", {
  ruleId: ref("rule_id").notNull().references(() => opsAutomationRules.id),
  ticketId: ref("ticket_id").notNull().references(() => tickets.id),
  revision: text("revision").notNull(),
  status: text("status").$type<"sent" | "skipped" | "failed">().notNull(),
  reason: text("reason"),
  occurredAt: now("occurred_at"),
}, (t) => [
  primaryKey({ columns: [t.ruleId, t.ticketId, t.revision] }),
  index("ops_automation_runs_rule_time_idx").on(t.ruleId, t.occurredAt.desc()),
  check("ops_automation_runs_status_ck", sql`status IN ('sent', 'skipped', 'failed')`),
]);

export const ticketViews = pgTable(
  "ticket_views",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    ownerUserId: ref("owner_user_id")
      .notNull()
      .references(() => users.id),
    teamId: ref("team_id").references(() => teams.id),
    name: text("name").notNull(),
    filters: jsonb("filters").$type<Record<string, unknown>>().notNull(),
    version: integer("version").notNull().default(1),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    check("ticket_views_name_ck", sql`char_length(name) BETWEEN 1 AND 60`),
    check("ticket_views_filters_ck", sql`jsonb_typeof(filters) = 'object'`),
    uniqueIndex("ticket_views_personal_key").on(t.ownerUserId, t.name).where(sql`team_id IS NULL`),
    uniqueIndex("ticket_views_team_key").on(t.teamId, t.name).where(sql`team_id IS NOT NULL`),
    index("ticket_views_org_idx").on(t.organizationId),
  ],
);

// ── M11 관계·처분·해결 확인·OLA·승인(테이블 정의서 18장) ──────────────

export type RelationKind = "related" | "duplicate";
export type DispositionReason = "already_fixed" | "config_change" | "duplicate" | "cannot_reproduce" | "approval_rejected" | "withdrawn" | "invalid";
export type SpanEnd = "handoff" | "unassigned" | "resolved" | "closed";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export const ticketRelations = pgTable(
  "ticket_relations",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").$type<RelationKind>().notNull(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    targetTicketId: ref("target_ticket_id")
      .notNull()
      .references(() => tickets.id),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
  },
  (t) => [
    check("ticket_relations_kind_ck", sql`kind IN ('related', 'duplicate')`),
    check("ticket_relations_self_ck", sql`ticket_id <> target_ticket_id`),
    uniqueIndex("ticket_relations_pair_key").on(sql`least(ticket_id, target_ticket_id)`, sql`greatest(ticket_id, target_ticket_id)`),
    uniqueIndex("ticket_relations_primary_key").on(t.ticketId).where(sql`kind = 'duplicate'`),
    index("ticket_relations_target_idx").on(t.targetTicketId),
  ],
);

export const approvalPolicies = pgTable(
  "approval_policies",
  {
    subtypeId: ref("subtype_id")
      .primaryKey()
      .references(() => serviceSubtypes.id),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    approverUserId: ref("approver_user_id")
      .notNull()
      .references(() => users.id),
    isActive: boolean("is_active").notNull().default(true),
    updatedAt: now("updated_at"),
  },
);

export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    approverUserId: ref("approver_user_id")
      .notNull()
      .references(() => users.id),
    status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
    summary: text("summary"),
    requestedBy: ref("requested_by").references(() => users.id),
    requestedAt: now("requested_at"),
    dueAt: at("due_at").notNull(),
    decidedBy: ref("decided_by").references(() => users.id),
    decidedAt: at("decided_at"),
    decisionReason: text("decision_reason"),
  },
  (t) => [
    check("approval_requests_status_ck", sql`status IN ('pending', 'approved', 'rejected')`),
    check("approval_requests_decided_ck", sql`(status = 'pending') = (decided_at IS NULL)`),
    check("approval_requests_reason_ck", sql`status <> 'rejected' OR decision_reason IS NOT NULL`),
    check("approval_requests_text_ck", sql`char_length(summary) BETWEEN 1 AND 5000 AND char_length(decision_reason) BETWEEN 1 AND 2000`),
    uniqueIndex("approval_requests_pending_key").on(t.ticketId).where(sql`status = 'pending'`),
    index("approval_requests_ticket_idx").on(t.ticketId, t.requestedAt),
  ],
);

export const ticketDispositions = pgTable(
  "ticket_dispositions",
  {
    id: id(),
    publicId: publicId(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    reason: text("reason").$type<DispositionReason>().notNull(),
    evidence: text("evidence").notNull(),
    customerMessage: text("customer_message"),
    primaryTicketId: ref("primary_ticket_id").references(() => tickets.id),
    approvalRequestId: ref("approval_request_id").references(() => approvalRequests.id),
    decidedBy: ref("decided_by")
      .notNull()
      .references(() => users.id),
    decidedAt: now("decided_at"),
  },
  (t) => [
    check(
      "ticket_dispositions_reason_ck",
      sql`reason IN ('already_fixed', 'config_change', 'duplicate', 'cannot_reproduce', 'approval_rejected', 'withdrawn', 'invalid')`,
    ),
    check("ticket_dispositions_message_ck", sql`(reason = 'invalid') = (customer_message IS NULL)`),
    check("ticket_dispositions_primary_ck", sql`(reason = 'duplicate') = (primary_ticket_id IS NOT NULL)`),
    check("ticket_dispositions_approval_ck", sql`(reason = 'approval_rejected') = (approval_request_id IS NOT NULL)`),
    check("ticket_dispositions_text_ck", sql`char_length(evidence) BETWEEN 1 AND 2000 AND char_length(customer_message) BETWEEN 1 AND 20000`),
    index("ticket_dispositions_ticket_idx").on(t.ticketId),
  ],
);

export const resolutionPolicies = pgTable(
  "resolution_policies",
  {
    id: id(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    customerId: ref("customer_id"),
    enabled: boolean("enabled").notNull(),
    days: integer("days").notNull(),
    updatedBy: ref("updated_by").references(() => users.id),
    updatedAt: now("updated_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.customerId], foreignColumns: [customers.organizationId, customers.id] }),
    unique("resolution_policies_scope_key").on(t.organizationId, t.customerId).nullsNotDistinct(),
    check("resolution_policies_days_ck", sql`days BETWEEN 1 AND 90`),
  ],
);

export const olaPolicies = pgTable(
  "ola_policies",
  {
    teamId: ref("team_id")
      .primaryKey()
      .references(() => teams.id),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    targetMinutes: integer("target_minutes").notNull(),
    calendarId: ref("calendar_id").references(() => businessCalendars.id),
    isActive: boolean("is_active").notNull().default(true),
    updatedAt: now("updated_at"),
  },
  () => [check("ola_policies_target_ck", sql`target_minutes BETWEEN 1 AND 525600`)],
);

export const olaSpans = pgTable(
  "ola_spans",
  {
    id: id(),
    ticketId: ref("ticket_id")
      .notNull()
      .references(() => tickets.id),
    teamId: ref("team_id")
      .notNull()
      .references(() => teams.id),
    startedAt: at("started_at").notNull(),
    endedAt: at("ended_at"),
    targetMinutes: integer("target_minutes"),
    dueAt: at("due_at"),
    endReason: text("end_reason").$type<SpanEnd>(),
  },
  (t) => [
    check("ola_spans_end_ck", sql`(ended_at IS NULL) = (end_reason IS NULL) AND (ended_at IS NULL OR ended_at >= started_at)`),
    check("ola_spans_reason_ck", sql`end_reason IN ('handoff', 'unassigned', 'resolved', 'closed')`),
    check("ola_spans_due_ck", sql`(target_minutes IS NULL) = (due_at IS NULL)`),
    uniqueIndex("ola_spans_open_key").on(t.ticketId).where(sql`ended_at IS NULL`),
    index("ola_spans_ticket_idx").on(t.ticketId, t.startedAt),
  ],
);

// ── 코드 값 ─────────────────────────────────────────────────────

export type Role = "admin" | "agent" | "member" | "customer_admin" | "customer";
export type TicketType = "incident" | "bug" | "service_request" | "improvement";
export type TicketStatus = "new" | "in_progress" | "waiting_for_requester" | "resolved" | "closed";
export type Channel = "portal" | "public_form" | "widget" | "email" | "api" | "monitoring";
export type Via = "web" | "api" | "mcp" | "system";
export type MessageVia = Via | "email";
export type Urgency = "low" | "medium" | "high" | "critical";
export type Impact = "low" | "medium" | "high";
export type Priority = "p1" | "p2" | "p3" | "p4";
export type CloseReason = "confirmed" | "staff_closed" | "no_response";
export type MessagePurpose = "reply" | "note" | "waiting" | "resolution" | "reopen" | "reopen_request" | "system";
export type TaskStatus = "todo" | "in_progress" | "done";
export type TransferStatus = "queued" | "in_progress" | "linked" | "not_created" | "needs_review" | "unlinked";
export type TransferError = "config" | "permission" | "temporary" | "rejected" | "unknown";
export type TicketEventKind =
  | "created"
  | "classified"
  | "assigned"
  | "status_changed"
  | "participant_added"
  | "participant_removed"
  | "project_linked"
  | "cycle_changed"
  | "task_linked"
  | "time_logged"
  | "draft_approved"
  | "draft_discarded"
  | "reopen_requested"
  | "reopen_request_dismissed"
  | "reminder_sent"
  | "transfer_requested"
  | "transfer_linked"
  | "transfer_failed"
  | "transfer_unlinked"
  | "issue_state_changed"
  | "pull_request_changed"
  | "change_set_changed"
  | "qa_recorded"
  | "deploy_verified"
  | "sla_warning"
  | "sla_breached"
  | "deployment_rolled_back"
  | "monitoring_alert"
  | "monitoring_resolved"
  | "problem_linked"
  | "problem_unlinked"
  | "relation_added"
  | "relation_removed"
  | "disposition_recorded"
  | "approval_requested"
  | "approval_decided";
export const NOTIFICATION_KIND_LIST = [
  "ticket_created",
  "ticket_assigned",
  "mentioned",
  "requester_replied",
  "reopen_requested",
  "draft_created",
  "task_assigned",
  "participant_added",
  "public_reply",
  "resolved",
  "waiting_reminder",
  "closed_no_response",
  "transfer_failed",
  "mail_held",
  "ticket_received",
  "sla_warning",
  "sla_breached",
  "approval_requested",
  "approval_decided",
  "repository_assigned",
  "repository_deployment",
  "project_qa_ready",
  "deployment_confirmation_missing",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KIND_LIST)[number];
export type TokenScope = "tickets:read" | "tickets:write" | "notes:write" | "projects:read" | "projects:write";
export type TokenRevokeReason = "manual" | "role_changed" | "deactivated" | "admin_recovered";
export type MailKind = "invitation" | "password_reset" | "admin_notice" | "ticket_notice";
export type AuditTarget =
  | "user"
  | "session"
  | "invitation"
  | "customer"
  | "team"
  | "request_form"
  | "ticket"
  | "organization"
  | "api_token"
  | "project"
  | "widget"
  | "task"
  | "cycle"
  | "assignment_rule"
  | "time_entry"
  | "reply_draft"
  | "github_installation"
  | "github_transfer"
  | "mailbox"
  | "inbound_mail"
  | "business_calendar"
  | "sla_policy"
  | "github_account"
  | "task_issue_link"
  | "monitoring_source"
  | "problem"
  | "knowledge_article"
  | "project_repository"
  | "reply_template"
  | "notification_channel"
  | "work_channel"
  | "service_connection";
export type SecurityEventKind =
  | "login_failed"
  | "reauth_failed"
  | "token_rejected"
  | "token_scope_denied"
  | "token_action_denied"
  | "token_source_denied"
  | "out_of_scope_access";
export type RateScope =
  | "public_form_source"
  | "public_form"
  | "widget_source"
  | "widget_project"
  | "auth_source"
  | "password_reset_account"
  | "api_token"
  | "public_upload_source"
  | "public_upload_form"
  | "public_read_source";

// ── v0.26 프로젝트 다중 저장소(테이블 정의서 19장) ───────────────

export const projectRepositories = pgTable(
  "project_repositories",
  {
    id: id(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: ref("project_id").notNull(),
    repositoryId: ref("repository_id").notNull(),
    label: text("label").notNull(),
    routingNotes: text("routing_notes"),
    isDefault: boolean("is_default").notNull().default(false),
    issueImportMode: text("issue_import_mode").$type<"off" | "label" | "milestone">().notNull().default("off"),
    issueImportValue: text("issue_import_value"),
    devBranch: text("dev_branch"),
    stageBranch: text("stage_branch"),
    prodBranch: text("prod_branch"),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by").references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
    removedAt: at("removed_at"),
    removedBy: ref("removed_by").references(() => users.id),
  },
  (t) => [
    unique("project_repositories_org_id_key").on(t.organizationId, t.id),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    foreignKey({ columns: [t.organizationId, t.repositoryId], foreignColumns: [githubRepositories.organizationId, githubRepositories.id] }),
    check("project_repositories_label_ck", sql`char_length(label) BETWEEN 1 AND 30`),
    check("project_repositories_routing_notes_ck", sql`char_length(routing_notes) <= 1000`),
    check(
      "project_repositories_import_ck",
      sql`issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR (issue_import_value IS NOT NULL AND char_length(issue_import_value) BETWEEN 1 AND 100))`,
    ),
    check("project_repositories_version_ck", sql`version >= 1`),
    check(
      "project_repositories_release_branches_ck",
      sql`(dev_branch IS NULL AND stage_branch IS NULL AND prod_branch IS NULL)
        OR (num_nonnulls(dev_branch, stage_branch, prod_branch) = 3
          AND char_length(dev_branch) BETWEEN 1 AND 255 AND char_length(stage_branch) BETWEEN 1 AND 255 AND char_length(prod_branch) BETWEEN 1 AND 255
          AND dev_branch <> stage_branch AND dev_branch <> prod_branch AND stage_branch <> prod_branch)`,
    ),
    check("project_repositories_removed_ck", sql`removed_at IS NULL OR (NOT is_default AND issue_import_mode = 'off')`),
    uniqueIndex("project_repositories_active_key").on(t.projectId, t.repositoryId).where(sql`removed_at IS NULL`),
    uniqueIndex("project_repositories_label_key").on(t.projectId, sql`lower(label)`).where(sql`removed_at IS NULL`),
    uniqueIndex("project_repositories_default_key").on(t.projectId).where(sql`is_default AND removed_at IS NULL`),
    index("project_repositories_repo_idx").on(t.repositoryId).where(sql`removed_at IS NULL`),
  ],
);

export const repositoryReleasePlans = pgTable(
  "repository_release_plans",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id").notNull(),
    projectId: ref("project_id").notNull(),
    repositoryId: ref("repository_id").notNull(),
    environment: text("environment").$type<ReleaseEnvironment>().notNull(),
    sourceBranch: text("source_branch").notNull(),
    targetBranch: text("target_branch").notNull(),
    name: text("name").notNull(),
    notes: text("notes").notNull(),
    branches: jsonb("branches").$type<ReleaseCandidate[]>().notNull(),
    references: jsonb("references").$type<ReleaseReference[]>().notNull().default([]),
    kind: text("kind").$type<ReleaseKind>().notNull().default("standard"),
    groupName: text("group_name"),
    deploymentEnvironment: text("deployment_environment"),
    promotion: jsonb("promotion").$type<ReleasePromotion>(),
    qa: jsonb("qa").$type<ReleaseQa>(),
    scopeVersion: integer("scope_version").notNull().default(1),
    mergeBackBranch: text("merge_back_branch"),
    mergeBack: jsonb("merge_back").$type<MergeBack>(),
    version: integer("version").notNull().default(1),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    foreignKey({ columns: [t.organizationId, t.repositoryId], foreignColumns: [githubRepositories.organizationId, githubRepositories.id] }),
    unique("repository_release_plans_name_key").on(t.projectId, t.repositoryId, t.environment, t.name),
    unique("repository_release_plans_id_repo_key").on(t.id, t.repositoryId),
    check("repository_release_plans_environment_ck", sql`environment IN ('stage', 'prod')`),
    check("repository_release_plans_refs_ck", sql`char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255
      AND ((kind = 'standard' AND source_branch <> target_branch AND merge_back_branch IS NULL AND merge_back IS NULL)
        OR (kind = 'hotfix' AND environment = 'prod' AND source_branch = target_branch
          AND merge_back_branch IS NOT NULL AND char_length(merge_back_branch) BETWEEN 1 AND 255 AND merge_back_branch <> source_branch AND promotion IS NULL))`),
    check("repository_release_plans_text_ck", sql`char_length(name) BETWEEN 1 AND 100 AND char_length(notes) <= 12000`),
    check("repository_release_plans_branches_ck", sql`CASE WHEN jsonb_typeof(branches) = 'array' AND jsonb_typeof("references") = 'array'
      THEN jsonb_array_length(branches) <= 50 AND jsonb_array_length("references") <= 20
        AND jsonb_array_length(branches) + jsonb_array_length("references") >= 1 ELSE false END`),
    check("repository_release_plans_version_ck", sql`version >= 1 AND scope_version >= 1`),
    check("repository_release_plans_group_ck", sql`char_length(group_name) BETWEEN 1 AND 100`),
    check("repository_release_plans_deploy_env_ck", sql`char_length(deployment_environment) BETWEEN 1 AND 100`),
    check("repository_release_plans_promotion_ck", sql`promotion IS NULL OR (kind = 'standard' AND environment = 'prod')`),
    uniqueIndex("repository_release_plans_group_key").on(t.projectId, t.groupName, t.repositoryId, t.environment).where(sql`group_name IS NOT NULL`),
    index("repository_release_plans_created_idx").on(t.projectId, t.repositoryId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
  ],
);

export const releasePlanDeployments = pgTable(
  "release_plan_deployments",
  {
    planId: ref("plan_id").notNull(),
    repositoryId: ref("repository_id").notNull(),
    deploymentId: ref("deployment_id").notNull(),
    scopeVersion: integer("scope_version").notNull(),
    branches: jsonb("branches").$type<Pick<ReleaseCandidate, "number" | "sha">[]>().notNull(),
    evidence: text("evidence"),
    linkedAt: now("linked_at"),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.deploymentId] }),
    foreignKey({ columns: [t.planId, t.repositoryId], foreignColumns: [repositoryReleasePlans.id, repositoryReleasePlans.repositoryId] }),
    foreignKey({ columns: [t.deploymentId, t.repositoryId], foreignColumns: [deploymentRecords.id, deploymentRecords.repositoryId] }),
    check("release_plan_deployments_scope_ck", sql`scope_version >= 1`),
    check("release_plan_deployments_evidence_ck", sql`char_length(evidence) BETWEEN 1 AND 1000`),
    index("release_plan_deployments_record_idx").on(t.deploymentId),
  ],
);
export const projectRepositoryOwners = pgTable(
  "project_repository_owners",
  {
    organizationId: ref("organization_id").notNull(),
    projectRepositoryId: ref("project_repository_id").notNull(),
    userId: ref("user_id").notNull(),
    addedAt: now("added_at"),
    addedBy: ref("added_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.projectRepositoryId, t.userId] }),
    foreignKey({ columns: [t.organizationId, t.projectRepositoryId], foreignColumns: [projectRepositories.organizationId, projectRepositories.id] }),
    foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    index("project_repository_owners_user_idx").on(t.userId),
  ],
);

export const cycleReleases = pgTable(
  "cycle_releases",
  {
    cycleId: ref("cycle_id")
      .notNull()
      .references(() => cycles.id),
    repositoryId: ref("repository_id").notNull(),
    deploymentRecordId: ref("deployment_record_id").notNull(),
    setBy: ref("set_by")
      .notNull()
      .references(() => users.id),
    setAt: now("set_at"),
  },
  (t) => [
    primaryKey({ columns: [t.cycleId, t.repositoryId] }),
    foreignKey({ columns: [t.deploymentRecordId, t.repositoryId], foreignColumns: [deploymentRecords.id, deploymentRecords.repositoryId] }),
    index("cycle_releases_record_idx").on(t.deploymentRecordId),
  ],
);

// ── v0.27 답변 템플릿, 외부 알림 채널 ─────────────────────────────

/** 외부 채널로 보낼 수 있는 알림 종류(코드·상태 정의서 20.3). 팀이 함께 봐야 하는 사건만 둔다. */
export const CHANNEL_EVENTS = [
  "ticket_created",
  "sla_warning",
  "sla_breached",
  "reopen_requested",
  "approval_requested",
  "transfer_failed",
  "mail_held",
  "repository_deployment",
  "project_qa_ready",
  "deployment_confirmation_missing",
] as const;
export type ChannelEvent = (typeof CHANNEL_EVENTS)[number];
const CHANNEL_EVENT_LIST = sql.raw(`ARRAY[${CHANNEL_EVENTS.map((k) => `'${k}'`).join(", ")}]::text[]`);

export const replyTemplates = pgTable(
  "reply_templates",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    scope: text("scope").$type<"shared" | "personal">().notNull(),
    ownerUserId: ref("owner_user_id"),
    name: text("name").notNull(),
    body: text("body").notNull(),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: ref("updated_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
    archivedAt: at("archived_at"),
    archivedBy: ref("archived_by").references(() => users.id),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.ownerUserId], foreignColumns: [users.organizationId, users.id] }),
    check("reply_templates_scope_ck", sql`scope IN ('shared', 'personal') AND (scope = 'personal') = (owner_user_id IS NOT NULL)`),
    check("reply_templates_name_ck", sql`char_length(name) BETWEEN 1 AND 80`),
    check("reply_templates_body_ck", sql`char_length(body) BETWEEN 1 AND 20000`),
    check("reply_templates_version_ck", sql`version >= 1`),
    uniqueIndex("reply_templates_shared_name_key").on(t.organizationId, sql`lower(name)`).where(sql`scope = 'shared' AND archived_at IS NULL`),
    uniqueIndex("reply_templates_personal_name_key").on(t.ownerUserId, sql`lower(name)`).where(sql`scope = 'personal' AND archived_at IS NULL`),
    index("reply_templates_org_idx").on(t.organizationId).where(sql`archived_at IS NULL`),
  ],
);

export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    format: text("format").$type<"slack" | "json">().notNull(),
    urlSealed: text("url_sealed").notNull(),
    urlHost: text("url_host").notNull(),
    secretSealed: text("secret_sealed"),
    events: text("events").array().$type<ChannelEvent[]>().notNull(),
    teamId: ref("team_id"),
    projectId: ref("project_id"),
    isActive: boolean("is_active").notNull().default(true),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    autoDisabledAt: at("auto_disabled_at"),
    lastSentAt: at("last_sent_at"),
    lastFailedAt: at("last_failed_at"),
    lastError: text("last_error"),
    version: integer("version").notNull().default(1),
    createdBy: ref("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: now("created_at"),
    updatedAt: now("updated_at"),
    archivedAt: at("archived_at"),
  },
  (t) => [
    unique("notification_channels_org_id_key").on(t.organizationId, t.id),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
    foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
    check("notification_channels_name_ck", sql`char_length(name) BETWEEN 1 AND 60`),
    check("notification_channels_format_ck", sql`format IN ('slack', 'json') AND (format = 'json') = (secret_sealed IS NOT NULL)`),
    check("notification_channels_host_ck", sql`char_length(url_host) BETWEEN 1 AND 255`),
    check("notification_channels_events_ck", sql`cardinality(events) BETWEEN 1 AND ${sql.raw(String(CHANNEL_EVENTS.length))} AND events <@ ${CHANNEL_EVENT_LIST}`),
    check("notification_channels_failures_ck", sql`consecutive_failures >= 0 AND version >= 1`),
    check("notification_channels_error_ck", sql`char_length(last_error) <= 500`),
    check("notification_channels_disabled_ck", sql`auto_disabled_at IS NULL OR NOT is_active`),
    check("notification_channels_archived_ck", sql`archived_at IS NULL OR NOT is_active`),
    uniqueIndex("notification_channels_name_key").on(t.organizationId, sql`lower(name)`).where(sql`archived_at IS NULL`),
  ],
);

export const channelDeliveries = pgTable(
  "channel_deliveries",
  {
    id: id(),
    publicId: publicId(),
    organizationId: ref("organization_id").notNull(),
    channelId: ref("channel_id").notNull(),
    kind: text("kind").$type<ChannelEvent | "test">().notNull(),
    ticketId: ref("ticket_id").references(() => tickets.id),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    dedupeKey: text("dedupe_key"),
    status: text("status").$type<"queued" | "sent" | "failed">().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: now("created_at"),
    sentAt: at("sent_at"),
  },
  (t) => [
    foreignKey({ columns: [t.organizationId, t.channelId], foreignColumns: [notificationChannels.organizationId, notificationChannels.id] }),
    check("channel_deliveries_status_ck", sql`status IN ('queued', 'sent', 'failed')`),
    check("channel_deliveries_attempts_ck", sql`attempts >= 0`),
    check("channel_deliveries_error_ck", sql`char_length(last_error) <= 500`),
    check("channel_deliveries_dedupe_ck", sql`char_length(dedupe_key) BETWEEN 1 AND 200`),
    check("channel_deliveries_sent_ck", sql`(status = 'sent') = (sent_at IS NOT NULL)`),
    uniqueIndex("channel_deliveries_dedupe_key").on(t.channelId, t.dedupeKey).where(sql`dedupe_key IS NOT NULL`),
    index("channel_deliveries_channel_idx").on(t.channelId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index("channel_deliveries_failed_idx").on(t.organizationId, t.createdAt).where(sql`status = 'failed'`),
  ],
);

// 운영 채널. 외부 웹훅 채널과 수신 이벤트를 공유한다.
export const workChannels = pgTable("work_channels", {
  id: id(),
  publicId: publicId(),
  organizationId: ref("organization_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  teamId: ref("team_id"),
  projectId: ref("project_id"),
  events: text("events").array().$type<ChannelEvent[]>().notNull(),
  archivedAt: at("archived_at"),
  createdAt: now("created_at"),
}, (t) => [
  unique("work_channels_org_id_key").on(t.organizationId, t.id),
  uniqueIndex("work_channels_name_key").on(t.organizationId, sql`lower(${t.name})`).where(sql`archived_at IS NULL`),
  foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [teams.organizationId, teams.id] }),
  foreignKey({ columns: [t.organizationId, t.projectId], foreignColumns: [projects.organizationId, projects.id] }),
  check("work_channels_scope_ck", sql`num_nonnulls(team_id, project_id) <= 1`),
  check("work_channels_name_ck", sql`char_length(name) BETWEEN 1 AND 60 AND char_length(description) <= 400`),
  check("work_channels_events_ck", sql`events <@ ${CHANNEL_EVENT_LIST}`),
]);

export const workChannelMessages = pgTable("work_channel_messages", {
  id: id(),
  publicId: publicId(),
  organizationId: ref("organization_id").notNull(),
  channelId: ref("channel_id").notNull(),
  parentId: ref("parent_id"),
  authorId: ref("author_id"),
  ticketId: ref("ticket_id"),
  event: text("event").$type<ChannelEvent>(),
  sourcePath: text("source_path"),
  dedupeKey: text("dedupe_key"),
  body: text("body").notNull(),
  pinnedAt: at("pinned_at"),
  createdAt: now("created_at"),
}, (t) => [
  unique("work_channel_messages_channel_id_key").on(t.channelId, t.id),
  foreignKey({ columns: [t.organizationId, t.channelId], foreignColumns: [workChannels.organizationId, workChannels.id] }),
  foreignKey({ columns: [t.organizationId, t.authorId], foreignColumns: [users.organizationId, users.id] }),
  foreignKey({ columns: [t.channelId, t.parentId], foreignColumns: [t.channelId, t.id] }),
  foreignKey({ columns: [t.organizationId, t.ticketId], foreignColumns: [tickets.organizationId, tickets.id] }),
  uniqueIndex("work_channel_messages_dedupe_key").on(t.channelId, t.dedupeKey).where(sql`dedupe_key IS NOT NULL`),
  index("work_channel_messages_thread_idx").on(t.channelId, t.parentId, t.createdAt, t.id),
  check("work_channel_messages_body_ck", sql`char_length(body) BETWEEN 1 AND 4000`),
  check("work_channel_messages_origin_ck", sql`(event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(${CHANNEL_EVENT_LIST}) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL)`),
]);

export const workChannelSubscriptions = pgTable("work_channel_subscriptions", {
  channelId: ref("channel_id").notNull().references(() => workChannels.id),
  userId: ref("user_id").notNull().references(() => users.id),
  mode: text("mode").$type<"all" | "mentions" | "selected" | "muted">().notNull(),
  events: text("events").array().$type<ChannelEvent[]>().notNull(),
  since: now("since"),
}, (t) => [
  primaryKey({ columns: [t.channelId, t.userId] }),
  check("work_channel_subscriptions_mode_ck", sql`mode IN ('all', 'mentions', 'selected', 'muted')`),
  check("work_channel_subscriptions_events_ck", sql`events <@ ${CHANNEL_EVENT_LIST}`),
]);

export const workChannelMentions = pgTable("work_channel_mentions", {
  messageId: ref("message_id").notNull().references(() => workChannelMessages.id),
  userId: ref("user_id").notNull().references(() => users.id),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.userId] }),
  index("work_channel_mentions_user_idx").on(t.userId, t.messageId),
]);

export const workChannelReceipts = pgTable("work_channel_receipts", {
  messageId: ref("message_id").notNull().references(() => workChannelMessages.id),
  userId: ref("user_id").notNull().references(() => users.id),
  readAt: at("read_at"),
  acknowledgedAt: at("acknowledged_at"),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.userId] }),
]);

// 같은 조직의 담당자끼리 주고받는 직접 메시지. 채널 멤버십과 별도로 대화 참여가 필요하다.
export const directConversations = pgTable("direct_conversations", {
  id: id(),
  publicId: publicId(),
  organizationId: ref("organization_id").notNull().references(() => organizations.id),
  participantKey: text("participant_key").notNull(),
  createdAt: now("created_at"),
  updatedAt: now("updated_at"),
}, (t) => [
  unique("direct_conversations_org_id_key").on(t.organizationId, t.id),
  unique("direct_conversations_participants_key").on(t.organizationId, t.participantKey),
]);

export const directParticipants = pgTable("direct_participants", {
  organizationId: ref("organization_id").notNull(),
  conversationId: ref("conversation_id").notNull(),
  userId: ref("user_id").notNull(),
  lastReadMessageId: ref("last_read_message_id"),
}, (t): PgTableExtraConfigValue[] => [
  primaryKey({ columns: [t.conversationId, t.userId] }),
  foreignKey({ columns: [t.organizationId, t.conversationId], foreignColumns: [directConversations.organizationId, directConversations.id] }),
  foreignKey({ columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
  foreignKey({
    columns: [t.conversationId, t.lastReadMessageId],
    foreignColumns: [directMessages.conversationId, directMessages.id],
  }),
  index("direct_participants_user_idx").on(t.userId, t.conversationId),
]);

export const directMessages = pgTable("direct_messages", {
  id: id(),
  publicId: publicId(),
  conversationId: ref("conversation_id").notNull(),
  authorId: ref("author_id").notNull(),
  clientId: uuid("client_id").notNull(),
  body: text("body").notNull(),
  createdAt: now("created_at"),
}, (t): PgTableExtraConfigValue[] => [
  unique("direct_messages_conversation_id_key").on(t.conversationId, t.id),
  unique("direct_messages_client_key").on(t.conversationId, t.authorId, t.clientId),
  foreignKey({
    columns: [t.conversationId, t.authorId],
    foreignColumns: [directParticipants.conversationId, directParticipants.userId],
  }),
  check("direct_messages_body_ck", sql`char_length(body) BETWEEN 1 AND 4000`),
]);

export const taskSources = pgTable("task_sources", {
  projectId: ref("project_id").notNull(),
  taskId: ref("task_id").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull(),
}, (t) => [
  primaryKey({ columns: [t.projectId, t.url] }),
  foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [tasks.projectId, tasks.id] }),
  index("task_sources_task_idx").on(t.taskId),
]);

export const taskWorkEvents = pgTable("task_work_events", {
  id: id(),
  publicId: publicId(),
  taskId: ref("task_id").notNull().references(() => tasks.id),
  actorId: ref("actor_id").notNull().references(() => users.id),
  detail: jsonb("detail").$type<Pick<import("@/lib/task-work").WorkRecord, "action" | "review" | "recipient">>().notNull(),
  createdAt: now("created_at"),
}, (t) => [index("task_work_events_task_idx").on(t.taskId, t.id)]);

export const localAgents = pgTable("local_agents", {
  id: id(),
  publicId: publicId(),
  userId: ref("user_id").notNull().references(() => users.id),
  tokenId: ref("token_id").notNull().references(() => apiTokens.id),
  info: jsonb("info").$type<import("@/lib/agent").Identity>().notNull(),
  seenAt: now("seen_at"),
}, (t) => [index("local_agents_user_idx").on(t.userId, t.seenAt)]);

/** 로컬 에이전트를 켠 PC와 등록한 저장소 폴더(코드·상태 정의서 21.4). 폴더마다 local_agents 행을 하나 쓴다. */
export const localPcs = pgTable("local_pcs", {
  id: id(),
  publicId: publicId(),
  userId: ref("user_id").notNull().references(() => users.id),
  tokenId: ref("token_id").notNull().references(() => apiTokens.id),
  info: jsonb("info").$type<import("@/lib/agent").PcInfo>().notNull(),
  request: jsonb("request").$type<import("@/lib/agent").PcRequestState>(),
  seenAt: now("seen_at"),
}, (t) => [index("local_pcs_user_idx").on(t.userId, t.seenAt)]);

export const agentJobs = pgTable("agent_jobs", {
  id: id(),
  publicId: publicId(),
  agentId: ref("agent_id").notNull().references(() => localAgents.id),
  taskId: ref("task_id").notNull().references(() => tasks.id),
  version: integer("version").notNull(),
  spec: jsonb("spec").$type<import("@/lib/agent").Spec>().notNull(),
  state: text("state").$type<import("@/lib/agent").Job["state"]>().notNull(),
  report: jsonb("report").$type<import("@/lib/agent").Report>(),
  createdAt: now("created_at"),
  updatedAt: now("updated_at"),
}, (t) => [
  check("agent_jobs_state_ck", sql`state IN ('queued', 'running', 'stopping', 'success', 'failed', 'cancelled')`),
  index("agent_jobs_task_idx").on(t.taskId, t.id),
  index("agent_jobs_agent_idx").on(t.agentId, t.state),
  uniqueIndex("agent_jobs_busy").on(t.agentId).where(sql`state IN ('queued','running','stopping')`),
]);

/** 운영 설정에서 넣은 외부 서비스의 연결 값(코드·상태 정의서 22장). 비밀값은 암호화해 두고 다시 내보내지 않는다. */
export const serviceConnections = pgTable("service_connections", {
  id: id(),
  organizationId: ref("organization_id").notNull().references(() => organizations.id),
  service: text("service").$type<"github" | "jira" | "anthropic">().notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull(),
  secretSealed: text("secret_sealed"),
  version: integer("version").notNull().default(1),
  checkedAt: at("checked_at"),
  checkError: text("check_error"),
  updatedBy: ref("updated_by").notNull().references(() => users.id),
  createdAt: now("created_at"),
  updatedAt: now("updated_at"),
}, (t) => [
  unique("service_connections_service_key").on(t.organizationId, t.service),
  check("service_connections_service_ck", sql`service IN ('github', 'jira', 'anthropic')`),
  check("service_connections_version_ck", sql`version >= 1`),
  check("service_connections_error_ck", sql`check_error IN ('rejected', 'model', 'unreachable', 'unreadable')`),
]);

/** 직원이 연결한 본인의 Jira 계정(코드·상태 정의서 24.1). 조회와 게시를 본인 권한과 이름으로 한다. */
export const jiraAccounts = pgTable("jira_accounts", {
  userId: ref("user_id").primaryKey().references(() => users.id),
  organizationId: ref("organization_id").notNull().references(() => organizations.id),
  site: text("site").notNull(),
  email: text("email").notNull(),
  accountId: text("account_id").notNull(),
  accountName: text("account_name").notNull(),
  tokenSealed: text("token_sealed").notNull(),
  connectedAt: now("connected_at"),
}, (t) => [
  unique("jira_accounts_account_key").on(t.organizationId, t.accountId),
]);
