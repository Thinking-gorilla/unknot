CREATE TABLE "ops_automation_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ops_automation_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint,
	"recipient_id" bigint NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_automation_rules_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ops_automation_rules_trigger_ck" CHECK (trigger IN ('sla_unassigned', 'ready_for_qa')),
	CONSTRAINT "ops_automation_rules_name_ck" CHECK (char_length(name) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "ops_automation_runs" (
	"rule_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"revision" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_automation_runs_rule_id_ticket_id_revision_pk" PRIMARY KEY("rule_id","ticket_id","revision"),
	CONSTRAINT "ops_automation_runs_status_ck" CHECK (status IN ('sent', 'skipped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "ticket_release_updates" (
	"ticket_id" bigint NOT NULL,
	"change_set_version" integer NOT NULL,
	"version_name" text NOT NULL,
	"summary" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" bigint NOT NULL,
	"deployment_ids" bigint[] NOT NULL,
	CONSTRAINT "ticket_release_updates_ticket_id_change_set_version_pk" PRIMARY KEY("ticket_id","change_set_version"),
	CONSTRAINT "ticket_release_updates_text_ck" CHECK (char_length(version_name) BETWEEN 1 AND 100 AND char_length(summary) BETWEEN 1 AND 2000)
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "intake_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_rule_id_ops_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."ops_automation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ops_automation_rules_org_idx" ON "ops_automation_rules" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "ops_automation_runs_rule_time_idx" ON "ops_automation_runs" USING btree ("rule_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ticket_release_updates_published_idx" ON "ticket_release_updates" USING btree ("ticket_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tickets_intake_pending_idx" ON "tickets" USING btree ("organization_id","created_at") WHERE intake_reviewed_at IS NULL AND status NOT IN ('resolved', 'closed');