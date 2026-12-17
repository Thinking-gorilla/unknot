ALTER TABLE "github_transfers" ADD COLUMN "triage_run_id" bigint;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD COLUMN "routing_reason" text;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "routing_notes" text;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD COLUMN "triage_run_id" bigint;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD COLUMN "routing_reason" text;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD COLUMN "analysis" jsonb;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_routing_notes_ck" CHECK (char_length(routing_notes) <= 1000);