CREATE TABLE "project_automation_runs" (
	"ticket_id" bigint NOT NULL,
	"event" text NOT NULL,
	"revision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_automation_runs_ticket_id_event_revision_pk" PRIMARY KEY("ticket_id","event","revision")
);
--> statement-breakpoint
CREATE TABLE "ticket_satisfaction" (
	"ticket_id" bigint NOT NULL,
	"reopen_count" integer NOT NULL,
	"submitted_by" bigint NOT NULL,
	"rating" integer NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_satisfaction_ticket_id_reopen_count_pk" PRIMARY KEY("ticket_id","reopen_count"),
	CONSTRAINT "ticket_satisfaction_rating_ck" CHECK ("ticket_satisfaction"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "ticket_satisfaction_comment_ck" CHECK (char_length("ticket_satisfaction"."comment") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "notification_channels" DROP CONSTRAINT "notification_channels_events_ck";--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "work_channel_messages" DROP CONSTRAINT "work_channel_messages_origin_ck";--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" DROP CONSTRAINT "work_channel_subscriptions_events_ck";--> statement-breakpoint
ALTER TABLE "work_channels" DROP CONSTRAINT "work_channels_events_ck";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "qa_date" date;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "release_date" date;--> statement-breakpoint
ALTER TABLE "request_type_settings" ADD COLUMN "conditional_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "parent_ticket_id" bigint;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "predecessor_id" bigint;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "estimated_minutes" integer;--> statement-breakpoint
ALTER TABLE "project_automation_runs" ADD CONSTRAINT "project_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_predecessor_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","predecessor_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_key" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_parent_ticket_id_tickets_project_id_id_fk" FOREIGN KEY ("project_id","parent_ticket_id") REFERENCES "public"."tickets"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_parent_ticket_idx" ON "tasks" USING btree ("parent_ticket_id") WHERE parent_ticket_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_events_ck" CHECK (cardinality(events) BETWEEN 1 AND 10 AND events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_predecessor_ck" CHECK ("tasks"."predecessor_id" <> "tasks"."id");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_estimated_minutes_ck" CHECK ("tickets"."estimated_minutes" > 0);--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_origin_ck" CHECK ((event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL));--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT ON project_automation_runs, ticket_satisfaction TO unknot_app;
  END IF;
END $$;
