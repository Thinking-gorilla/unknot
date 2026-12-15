CREATE TABLE "channel_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint,
	"payload" jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "channel_deliveries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "channel_deliveries_status_ck" CHECK (status IN ('queued', 'sent', 'failed')),
	CONSTRAINT "channel_deliveries_attempts_ck" CHECK (attempts >= 0),
	CONSTRAINT "channel_deliveries_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "channel_deliveries_dedupe_ck" CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
	CONSTRAINT "channel_deliveries_sent_ck" CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	"url_sealed" text NOT NULL,
	"url_host" text NOT NULL,
	"secret_sealed" text,
	"events" text[] NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"auto_disabled_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"last_failed_at" timestamp with time zone,
	"last_error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "notification_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "notification_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "notification_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60),
	CONSTRAINT "notification_channels_format_ck" CHECK (format IN ('slack', 'json') AND (format = 'json') = (secret_sealed IS NOT NULL)),
	CONSTRAINT "notification_channels_host_ck" CHECK (char_length(url_host) BETWEEN 1 AND 255),
	CONSTRAINT "notification_channels_events_ck" CHECK (cardinality(events) BETWEEN 1 AND 8 AND events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[]),
	CONSTRAINT "notification_channels_failures_ck" CHECK (consecutive_failures >= 0 AND version >= 1),
	CONSTRAINT "notification_channels_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "notification_channels_disabled_ck" CHECK (auto_disabled_at IS NULL OR NOT is_active),
	CONSTRAINT "notification_channels_archived_ck" CHECK (archived_at IS NULL OR NOT is_active)
);
--> statement-breakpoint
CREATE TABLE "reply_templates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reply_templates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" bigint,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"updated_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by" bigint,
	CONSTRAINT "reply_templates_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "reply_templates_scope_ck" CHECK (scope IN ('shared', 'personal') AND (scope = 'personal') = (owner_user_id IS NOT NULL)),
	CONSTRAINT "reply_templates_name_ck" CHECK (char_length(name) BETWEEN 1 AND 80),
	CONSTRAINT "reply_templates_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "reply_templates_version_ck" CHECK (version >= 1)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_organization_id_channel_id_notification_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."notification_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_owner_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","owner_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_deliveries_dedupe_key" ON "channel_deliveries" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "channel_deliveries_channel_idx" ON "channel_deliveries" USING btree ("channel_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "channel_deliveries_failed_idx" ON "channel_deliveries" USING btree ("organization_id","created_at") WHERE status = 'failed';--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channels_name_key" ON "notification_channels" USING btree ("organization_id",lower(name)) WHERE archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reply_templates_shared_name_key" ON "reply_templates" USING btree ("organization_id",lower(name)) WHERE scope = 'shared' AND archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reply_templates_personal_name_key" ON "reply_templates" USING btree ("owner_user_id",lower(name)) WHERE scope = 'personal' AND archived_at IS NULL;--> statement-breakpoint
CREATE INDEX "reply_templates_org_idx" ON "reply_templates" USING btree ("organization_id") WHERE archived_at IS NULL;--> statement-breakpoint
CREATE INDEX "tickets_created_idx" ON "tickets" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "tickets_resolved_idx" ON "tickets" USING btree ("organization_id","resolved_at") WHERE resolved_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel'));