CREATE TABLE "business_calendars" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "business_calendars_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Seoul' NOT NULL,
	"hours" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_calendars_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "business_calendars_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "business_calendars_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(timezone) BETWEEN 1 AND 50),
	CONSTRAINT "business_calendars_hours_ck" CHECK (jsonb_typeof(hours) = 'array' AND jsonb_array_length(hours) = 7)
);
--> statement-breakpoint
CREATE TABLE "calendar_holidays" (
	"calendar_id" bigint NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "calendar_holidays_calendar_id_holiday_date_pk" PRIMARY KEY("calendar_id","holiday_date"),
	CONSTRAINT "calendar_holidays_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "sla_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"calendar_id" bigint NOT NULL,
	"targets" jsonb NOT NULL,
	"warn_percent" integer DEFAULT 80 NOT NULL,
	"pause_on_waiting" boolean DEFAULT true NOT NULL,
	"escalation_team_id" bigint,
	"escalation_user_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_policies_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "sla_policies_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "sla_policies_warn_ck" CHECK (warn_percent BETWEEN 50 AND 95)
);
--> statement-breakpoint
CREATE TABLE "ticket_deadlines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_deadlines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"policy_id" bigint NOT NULL,
	"policy_version" integer NOT NULL,
	"target_minutes" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"paused_minutes" integer DEFAULT 0 NOT NULL,
	"paused_at" timestamp with time zone,
	"warn_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"met_at" timestamp with time zone,
	"warned_at" timestamp with time zone,
	"breached_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_deadlines_ticket_kind_key" UNIQUE("ticket_id","kind"),
	CONSTRAINT "ticket_deadlines_kind_ck" CHECK (kind IN ('response', 'resolution')),
	CONSTRAINT "ticket_deadlines_minutes_ck" CHECK (target_minutes > 0 AND paused_minutes >= 0),
	CONSTRAINT "ticket_deadlines_order_ck" CHECK (warn_at <= due_at)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "business_calendars" ADD CONSTRAINT "business_calendars_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_holidays" ADD CONSTRAINT "calendar_holidays_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_team_id_teams_id_fk" FOREIGN KEY ("escalation_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_user_id_users_id_fk" FOREIGN KEY ("escalation_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_policy_id_sla_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_scope_key" ON "sla_policies" USING btree ("organization_id",coalesce("customer_id", 0)) WHERE is_active;--> statement-breakpoint
CREATE INDEX "ticket_deadlines_open_idx" ON "ticket_deadlines" USING btree ("due_at") WHERE met_at IS NULL AND paused_at IS NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy'));--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached'));--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached'));