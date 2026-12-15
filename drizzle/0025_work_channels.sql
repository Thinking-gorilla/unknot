CREATE TABLE "work_channel_mentions" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "work_channel_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "work_channel_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channel_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"parent_id" bigint,
	"author_id" bigint,
	"ticket_id" bigint,
	"event" text,
	"source_path" text,
	"dedupe_key" text,
	"body" text NOT NULL,
	"pinned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channel_messages_channel_id_key" UNIQUE("channel_id","id"),
	CONSTRAINT "work_channel_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 4000),
	CONSTRAINT "work_channel_messages_origin_ck" CHECK ((event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[]) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL))
);
--> statement-breakpoint
CREATE TABLE "work_channel_receipts" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"read_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "work_channel_receipts_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "work_channel_subscriptions" (
	"channel_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"events" text[] NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_subscriptions_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id"),
	CONSTRAINT "work_channel_subscriptions_mode_ck" CHECK (mode IN ('all', 'mentions', 'selected', 'muted')),
	CONSTRAINT "work_channel_subscriptions_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[])
);
--> statement-breakpoint
CREATE TABLE "work_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"events" text[] NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "work_channels_scope_ck" CHECK (num_nonnulls(team_id, project_id) <= 1),
	CONSTRAINT "work_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60 AND char_length(description) <= 400),
	CONSTRAINT "work_channels_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[])
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_channel_id_work_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."work_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_author_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","author_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_channel_id_parent_id_work_channel_messages_channel_id_id_fk" FOREIGN KEY ("channel_id","parent_id") REFERENCES "public"."work_channel_messages"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_ticket_id_tickets_organization_id_id_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "public"."tickets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_channel_id_work_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."work_channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_channel_mentions_user_idx" ON "work_channel_mentions" USING btree ("user_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_channel_messages_dedupe_key" ON "work_channel_messages" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "work_channel_messages_thread_idx" ON "work_channel_messages" USING btree ("channel_id","parent_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_channels_name_key" ON "work_channels" USING btree ("organization_id",lower("name")) WHERE archived_at IS NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel', 'work_channel'));