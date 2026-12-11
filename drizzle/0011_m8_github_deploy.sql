CREATE TABLE "check_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "check_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"check_run_id" bigint NOT NULL,
	"head_sha" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"conclusion" text,
	"url" text,
	"pr_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "check_runs_repo_run_key" UNIQUE("repository_id","check_run_id"),
	CONSTRAINT "check_runs_status_ck" CHECK (status IN ('queued', 'in_progress', 'completed')),
	CONSTRAINT "check_runs_text_ck" CHECK (char_length(head_sha) BETWEEN 1 AND 64 AND char_length(name) BETWEEN 1 AND 200 AND char_length(conclusion) <= 30 AND char_length(url) <= 500)
);
--> statement-breakpoint
CREATE TABLE "deployment_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deployment_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"github_deployment_id" bigint,
	"release_version" text,
	"environment" text,
	"is_production" boolean DEFAULT false NOT NULL,
	"result" text NOT NULL,
	"commit_sha" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"rolled_back_at" timestamp with time zone,
	"rolled_back_by_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_records_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deployment_records_repo_external_key" UNIQUE("repository_id","external_id"),
	CONSTRAINT "deployment_records_kind_ck" CHECK (kind IN ('release', 'deployment', 'rollback', 'approval')),
	CONSTRAINT "deployment_records_result_ck" CHECK ((kind = 'release' AND result = 'published') OR (kind IN ('deployment', 'rollback') AND result IN ('success', 'failure')) OR (kind = 'approval' AND result IN ('approved', 'rejected'))),
	CONSTRAINT "deployment_records_rollback_ck" CHECK ((rolled_back_at IS NULL) = (rolled_back_by_id IS NULL)),
	CONSTRAINT "deployment_records_text_ck" CHECK (char_length(external_id) BETWEEN 1 AND 100 AND char_length(release_version) <= 100 AND char_length(environment) <= 100 AND char_length(commit_sha) <= 64 AND char_length(url) <= 500)
);
--> statement-breakpoint
CREATE TABLE "deployment_ticket_links" (
	"deployment_record_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	CONSTRAINT "deployment_ticket_links_deployment_record_id_ticket_id_pk" PRIMARY KEY("deployment_record_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "github_accounts" (
	"organization_id" bigint NOT NULL,
	"login" text NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "github_accounts_organization_id_login_pk" PRIMARY KEY("organization_id","login"),
	CONSTRAINT "github_accounts_org_user_key" UNIQUE("organization_id","user_id"),
	CONSTRAINT "github_accounts_login_ck" CHECK (char_length(login) BETWEEN 1 AND 100 AND login = lower(login))
);
--> statement-breakpoint
CREATE TABLE "project_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"github_project_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"item_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"registered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_items_transfer_project_key" UNIQUE("transfer_id","github_project_id"),
	CONSTRAINT "project_items_status_ck" CHECK (status IN ('queued', 'registered', 'failed') AND (status <> 'registered' OR item_id IS NOT NULL)),
	CONSTRAINT "project_items_text_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100 AND char_length(item_id) <= 100 AND char_length(error_message) <= 500)
);
--> statement-breakpoint
CREATE TABLE "task_issue_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_issue_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"assignee_login" text,
	"sync_paused_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"synced_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_issue_links_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "task_issue_links_marker_unique" UNIQUE("marker"),
	CONSTRAINT "task_issue_links_origin_ck" CHECK (origin IN ('created', 'imported')),
	CONSTRAINT "task_issue_links_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'needs_review', 'not_created', 'disconnected')),
	CONSTRAINT "task_issue_links_linked_ck" CHECK (status <> 'linked' OR issue_number IS NOT NULL),
	CONSTRAINT "task_issue_links_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "task_issue_links_text_ck" CHECK (char_length(title) BETWEEN 1 AND 256 AND char_length(body) <= 20000 AND char_length(marker) <= 100 AND char_length(issue_url) <= 500
          AND char_length(assignee_login) <= 100 AND char_length(sync_paused_reason) <= 200 AND char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "release_record_id" bigint;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "release_set_by" bigint;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "release_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD COLUMN "deployment_record_id" bigint;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "github_project_id" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "issue_import_mode" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "issue_import_value" text;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_rolled_back_by_id_deployment_records_id_fk" FOREIGN KEY ("rolled_back_by_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_items" ADD CONSTRAINT "project_items_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deployment_records_repo_time_idx" ON "deployment_records" USING btree ("repository_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "deployment_ticket_links_ticket_idx" ON "deployment_ticket_links" USING btree ("ticket_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_issue_links_active_key" ON "task_issue_links" USING btree ("task_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX "task_issue_links_issue_key" ON "task_issue_links" USING btree ("repository_id","issue_number") WHERE status = 'linked';--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_record_id_deployment_records_id_fk" FOREIGN KEY ("release_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_set_by_users_id_fk" FOREIGN KEY ("release_set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link'));--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_ck" CHECK ((release_record_id IS NULL) = (release_set_by IS NULL) AND (release_record_id IS NULL) = (release_set_at IS NULL));--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_record_ck" CHECK ((source = 'deployment') = (deployment_record_id IS NOT NULL));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_github_project_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR char_length(issue_import_value) BETWEEN 1 AND 100));--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back'));