CREATE TABLE "triage_decisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "triage_decisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"run_id" bigint,
	"action" text NOT NULL,
	"before_type" text NOT NULL,
	"after_type" text NOT NULL,
	"before_team_id" bigint,
	"after_team_id" bigint,
	"reason" text NOT NULL,
	"decided_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "triage_decisions_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "triage_decisions_action_ck" CHECK (action IN ('accept', 'modify')),
	CONSTRAINT "triage_decisions_accept_ck" CHECK (action <> 'accept' OR run_id IS NOT NULL),
	CONSTRAINT "triage_decisions_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "triage_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "triage_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"run_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"model" text,
	"recommended_type" text,
	"recommended_team_id" bigint,
	"confidence" numeric(3, 2),
	"rationale" text,
	"redactions" jsonb DEFAULT '{"email":0,"phone":0,"rrn":0,"card":0,"secret":0}'::jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "triage_runs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "triage_runs_ticket_key" UNIQUE("ticket_id","run_key"),
	CONSTRAINT "triage_runs_status_ck" CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
	CONSTRAINT "triage_runs_type_ck" CHECK (recommended_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "triage_runs_result_ck" CHECK (status <> 'succeeded' OR (recommended_type IS NOT NULL AND confidence IS NOT NULL)),
	CONSTRAINT "triage_runs_confidence_ck" CHECK (confidence BETWEEN 0 AND 1),
	CONSTRAINT "triage_runs_text_ck" CHECK (char_length(run_key) BETWEEN 1 AND 100 AND char_length(rationale) <= 500 AND char_length(error) <= 500 AND char_length(model) <= 60)
);
--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_run_id_triage_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_before_team_id_teams_id_fk" FOREIGN KEY ("before_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_after_team_id_teams_id_fk" FOREIGN KEY ("after_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_recommended_team_id_teams_id_fk" FOREIGN KEY ("recommended_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "triage_decisions_ticket_idx" ON "triage_decisions" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "triage_runs_created_idx" ON "triage_runs" USING btree ("created_at");