CREATE TABLE "knowledge_articles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "knowledge_articles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"audience" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"updated_by" bigint NOT NULL,
	"submitted_at" timestamp with time zone,
	"published_by" bigint,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_articles_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "knowledge_articles_org_slug_key" UNIQUE("organization_id","slug"),
	CONSTRAINT "knowledge_articles_audience_ck" CHECK (audience IN ('public', 'internal')),
	CONSTRAINT "knowledge_articles_status_ck" CHECK (status IN ('draft', 'in_review', 'published')),
	CONSTRAINT "knowledge_articles_review_ck" CHECK (status <> 'in_review' OR submitted_at IS NOT NULL),
	CONSTRAINT "knowledge_articles_published_ck" CHECK (status <> 'published' OR (published_by IS NOT NULL AND published_at IS NOT NULL)),
	CONSTRAINT "knowledge_articles_text_ck" CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 80 AND char_length(title) BETWEEN 1 AND 200 AND char_length(body) BETWEEN 1 AND 50000)
);
--> statement-breakpoint
CREATE TABLE "knowledge_links" (
	"ticket_id" bigint NOT NULL,
	"article_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_links_ticket_id_article_id_pk" PRIMARY KEY("ticket_id","article_id")
);
--> statement-breakpoint
CREATE TABLE "monitoring_alerts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_alerts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source_id" bigint NOT NULL,
	"alert_key" text NOT NULL,
	"service" text NOT NULL,
	"environment" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"event_count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "monitoring_alerts_ticket_key" UNIQUE("ticket_id"),
	CONSTRAINT "monitoring_alerts_count_ck" CHECK (event_count >= 1 AND last_at >= first_at)
);
--> statement-breakpoint
CREATE TABLE "monitoring_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"status" text NOT NULL,
	"alert_key" text NOT NULL,
	"service" text NOT NULL,
	"environment" text NOT NULL,
	"severity" text,
	"title" text NOT NULL,
	"summary" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"alert_id" bigint,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_events_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "monitoring_events_source_external_key" UNIQUE("source_id","external_id"),
	CONSTRAINT "monitoring_events_status_ck" CHECK (status IN ('firing', 'resolved')),
	CONSTRAINT "monitoring_events_severity_ck" CHECK (severity IN ('critical', 'major', 'minor', 'info')),
	CONSTRAINT "monitoring_events_outcome_ck" CHECK (outcome IN ('ticket_created', 'grouped', 'resolved', 'ignored')),
	CONSTRAINT "monitoring_events_alert_ck" CHECK ((outcome = 'ignored') OR (alert_id IS NOT NULL)),
	CONSTRAINT "monitoring_events_text_ck" CHECK (char_length(external_id) BETWEEN 1 AND 200 AND char_length(alert_key) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100
          AND char_length(environment) BETWEEN 1 AND 50 AND char_length(title) BETWEEN 1 AND 200 AND char_length(summary) <= 5000 AND char_length(url) <= 2000)
);
--> statement-breakpoint
CREATE TABLE "monitoring_sources" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"project_id" bigint,
	"services" jsonb NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_received_at" timestamp with time zone,
	"last_result" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_sources_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "monitoring_sources_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "monitoring_sources_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "monitoring_sources_services_ck" CHECK (jsonb_typeof(services) = 'array' AND jsonb_array_length(services) BETWEEN 1 AND 20),
	CONSTRAINT "monitoring_sources_secret_version_ck" CHECK (secret_version >= 1),
	CONSTRAINT "monitoring_sources_result_ck" CHECK (last_result IN ('accepted', 'duplicate', 'rejected', 'auth_failed'))
);
--> statement-breakpoint
CREATE TABLE "problem_tasks" (
	"problem_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problem_tasks_problem_id_task_id_pk" PRIMARY KEY("problem_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "problem_tickets" (
	"problem_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problem_tickets_problem_id_ticket_id_pk" PRIMARY KEY("problem_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "problems" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "problems_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"service" text NOT NULL,
	"symptom" text NOT NULL,
	"cause" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"owner_user_id" bigint,
	"resolved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problems_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "problems_org_number_key" UNIQUE("organization_id","number"),
	CONSTRAINT "problems_status_ck" CHECK (status IN ('pending', 'investigating', 'known_error', 'resolved')),
	CONSTRAINT "problems_cause_ck" CHECK (status NOT IN ('known_error', 'resolved') OR cause IS NOT NULL),
	CONSTRAINT "problems_resolved_ck" CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
	CONSTRAINT "problems_text_ck" CHECK (char_length(title) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100 AND char_length(symptom) BETWEEN 1 AND 10000 AND char_length(cause) BETWEEN 1 AND 10000)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_channel_values_ck";--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_channel_ck";--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_article_id_knowledge_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."knowledge_articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_alert_id_monitoring_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."monitoring_alerts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_articles_org_updated_idx" ON "knowledge_articles" USING btree ("organization_id","updated_at");--> statement-breakpoint
CREATE INDEX "knowledge_links_article_idx" ON "knowledge_links" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "monitoring_alerts_key_idx" ON "monitoring_alerts" USING btree ("source_id","alert_key","service","environment");--> statement-breakpoint
CREATE INDEX "monitoring_events_source_idx" ON "monitoring_events" USING btree ("source_id","received_at");--> statement-breakpoint
CREATE INDEX "problem_tasks_task_idx" ON "problem_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "problem_tickets_ticket_idx" ON "problem_tickets" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "problems_org_updated_idx" ON "problems" USING btree ("organization_id","updated_at");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article'));--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_channel_values_ck" CHECK (channel IN ('portal', 'public_form', 'widget', 'email', 'api', 'monitoring'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_channel_ck" CHECK ((channel = 'portal'      AND requester_contact = 'account') OR
    (channel = 'api'         AND requester_contact = 'account') OR
    (channel = 'public_form' AND requester_contact = 'email' AND form_id IS NOT NULL) OR
    (channel = 'widget'      AND customer_id IS NOT NULL AND form_id IS NOT NULL AND requester_contact IN ('email', 'none')) OR
    (channel = 'email'       AND requester_contact IN ('account', 'email')) OR
    (channel = 'monitoring'  AND requester_contact = 'none'));