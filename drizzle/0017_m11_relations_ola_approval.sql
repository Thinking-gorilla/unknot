CREATE TABLE "approval_policies" (
	"subtype_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary" text,
	"requested_by" bigint,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	CONSTRAINT "approval_requests_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "approval_requests_status_ck" CHECK (status IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "approval_requests_decided_ck" CHECK ((status = 'pending') = (decided_at IS NULL)),
	CONSTRAINT "approval_requests_reason_ck" CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
	CONSTRAINT "approval_requests_text_ck" CHECK (char_length(summary) BETWEEN 1 AND 5000 AND char_length(decision_reason) BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "ola_policies" (
	"team_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"target_minutes" integer NOT NULL,
	"calendar_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ola_policies_target_ck" CHECK (target_minutes BETWEEN 1 AND 525600)
);
--> statement-breakpoint
CREATE TABLE "ola_spans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ola_spans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"team_id" bigint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"target_minutes" integer,
	"due_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "ola_spans_end_ck" CHECK ((ended_at IS NULL) = (end_reason IS NULL) AND (ended_at IS NULL OR ended_at >= started_at)),
	CONSTRAINT "ola_spans_reason_ck" CHECK (end_reason IN ('handoff', 'unassigned', 'resolved', 'closed')),
	CONSTRAINT "ola_spans_due_ck" CHECK ((target_minutes IS NULL) = (due_at IS NULL))
);
--> statement-breakpoint
CREATE TABLE "resolution_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "resolution_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"customer_id" bigint,
	"enabled" boolean NOT NULL,
	"days" integer NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resolution_policies_scope_key" UNIQUE NULLS NOT DISTINCT("organization_id","customer_id"),
	CONSTRAINT "resolution_policies_days_ck" CHECK (days BETWEEN 1 AND 90)
);
--> statement-breakpoint
CREATE TABLE "ticket_dispositions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_dispositions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"evidence" text NOT NULL,
	"customer_message" text,
	"primary_ticket_id" bigint,
	"approval_request_id" bigint,
	"decided_by" bigint NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_dispositions_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_dispositions_reason_ck" CHECK (reason IN ('already_fixed', 'config_change', 'duplicate', 'cannot_reproduce', 'approval_rejected', 'withdrawn', 'invalid')),
	CONSTRAINT "ticket_dispositions_message_ck" CHECK ((reason = 'invalid') = (customer_message IS NULL)),
	CONSTRAINT "ticket_dispositions_primary_ck" CHECK ((reason = 'duplicate') = (primary_ticket_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_approval_ck" CHECK ((reason = 'approval_rejected') = (approval_request_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 2000 AND char_length(customer_message) BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE TABLE "ticket_relations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_relations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"target_ticket_id" bigint NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_relations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_relations_kind_ck" CHECK (kind IN ('related', 'duplicate')),
	CONSTRAINT "ticket_relations_self_ck" CHECK (ticket_id <> target_ticket_id)
);
--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_subtype_id_service_subtypes_id_fk" FOREIGN KEY ("subtype_id") REFERENCES "public"."service_subtypes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_primary_ticket_id_tickets_id_fk" FOREIGN KEY ("primary_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_target_ticket_id_tickets_id_fk" FOREIGN KEY ("target_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_pending_key" ON "approval_requests" USING btree ("ticket_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "approval_requests_ticket_idx" ON "approval_requests" USING btree ("ticket_id","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ola_spans_open_key" ON "ola_spans" USING btree ("ticket_id") WHERE ended_at IS NULL;--> statement-breakpoint
CREATE INDEX "ola_spans_ticket_idx" ON "ola_spans" USING btree ("ticket_id","started_at");--> statement-breakpoint
CREATE INDEX "ticket_dispositions_ticket_idx" ON "ticket_dispositions" USING btree ("ticket_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_relations_pair_key" ON "ticket_relations" USING btree (least(ticket_id, target_ticket_id),greatest(ticket_id, target_ticket_id));--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_relations_primary_key" ON "ticket_relations" USING btree ("ticket_id") WHERE kind = 'duplicate';--> statement-breakpoint
CREATE INDEX "ticket_relations_target_idx" ON "ticket_relations" USING btree ("target_ticket_id");--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided'));--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked',
                   'relation_added', 'relation_removed', 'disposition_recorded', 'approval_requested', 'approval_decided'));