CREATE TABLE "github_installations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_installations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_id" bigint NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"connected_by" bigint NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_installations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_installations_installation_id_unique" UNIQUE("installation_id"),
	CONSTRAINT "github_installations_login_ck" CHECK (char_length(account_login) BETWEEN 1 AND 100),
	CONSTRAINT "github_installations_type_ck" CHECK (account_type IN ('Organization', 'User')),
	CONSTRAINT "github_installations_status_ck" CHECK (status IN ('active', 'suspended', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "github_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_ref" bigint NOT NULL,
	"repo_id" bigint NOT NULL,
	"full_name" text NOT NULL,
	"is_private" boolean NOT NULL,
	"accessible" boolean DEFAULT true NOT NULL,
	"allowed" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_repositories_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_repositories_installation_repo_key" UNIQUE("installation_ref","repo_id"),
	CONSTRAINT "github_repositories_name_ck" CHECK (char_length(full_name) BETWEEN 3 AND 200)
);
--> statement-breakpoint
CREATE TABLE "github_setup_states" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_setup_states_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"state_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "github_setup_states_state_hash_unique" UNIQUE("state_hash"),
	CONSTRAINT "github_setup_states_hash_ck" CHECK (char_length(state_hash) = 64)
);
--> statement-breakpoint
CREATE TABLE "github_transfers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_transfers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"request_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"reconciled_at" timestamp with time zone,
	"reconcile_candidates" integer,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"issue_state_reason" text,
	"issue_synced_at" timestamp with time zone,
	"link_kind" text,
	"linked_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_transfers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_transfers_marker_unique" UNIQUE("marker"),
	CONSTRAINT "github_transfers_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'not_created', 'needs_review', 'unlinked')),
	CONSTRAINT "github_transfers_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "github_transfers_link_ck" CHECK (link_kind IN ('created', 'reconciled', 'manual')),
	CONSTRAINT "github_transfers_linked_ck" CHECK (status NOT IN ('linked', 'unlinked') OR (issue_number IS NOT NULL AND issue_url IS NOT NULL AND linked_at IS NOT NULL)),
	CONSTRAINT "github_transfers_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "github_transfers_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536),
	CONSTRAINT "github_transfers_message_ck" CHECK (char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);
--> statement-breakpoint
CREATE TABLE "pull_request_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pull_request_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"merged_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_links_transfer_pr_key" UNIQUE("transfer_id","pr_number"),
	CONSTRAINT "pull_request_links_state_ck" CHECK (state IN ('open', 'closed', 'merged')),
	CONSTRAINT "pull_request_links_merged_ck" CHECK ((state = 'merged') = (merged_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "transfer_previews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "transfer_previews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"ticket_version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfer_previews_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "transfer_previews_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "transfer_previews_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "webhook_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"installation_id" bigint,
	"repo_id" bigint,
	"subject" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_delivery_id_unique" UNIQUE("delivery_id"),
	CONSTRAINT "webhook_deliveries_status_ck" CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
	CONSTRAINT "webhook_deliveries_id_ck" CHECK (char_length(delivery_id) BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "repository_id" bigint;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_installation_ref_github_installations_id_fk" FOREIGN KEY ("installation_ref") REFERENCES "public"."github_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_installations_active_key" ON "github_installations" USING btree ("organization_id") WHERE status <> 'removed';--> statement-breakpoint
CREATE UNIQUE INDEX "github_transfers_active_key" ON "github_transfers" USING btree ("ticket_id","repository_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX "github_transfers_issue_key" ON "github_transfers" USING btree ("repository_id","issue_number") WHERE status = 'linked';--> statement-breakpoint
CREATE INDEX "github_transfers_ticket_idx" ON "github_transfers" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_received_idx" ON "webhook_deliveries" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer'));--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed'));--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed'));