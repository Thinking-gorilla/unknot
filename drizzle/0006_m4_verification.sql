CREATE TABLE "change_set_refs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_set_refs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"reason" text NOT NULL,
	"added_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_set_refs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "change_set_refs_kind_ck" CHECK (kind IN ('commit', 'release')),
	CONSTRAINT "change_set_refs_reference_ck" CHECK (char_length(reference) BETWEEN 1 AND 200 AND (kind <> 'commit' OR reference ~ '^[0-9a-f]{7,40}$')),
	CONSTRAINT "change_set_refs_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "deploy_verifications" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deploy_verifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"qa_result_id" bigint NOT NULL,
	"source" text NOT NULL,
	"version_ref" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"result" text NOT NULL,
	"evidence" text NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_verifications_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deploy_verifications_source_ck" CHECK (source IN ('manual', 'deployment')),
	CONSTRAINT "deploy_verifications_result_ck" CHECK (result IN ('success', 'failed')),
	CONSTRAINT "deploy_verifications_version_ck" CHECK (char_length(version_ref) BETWEEN 1 AND 100),
	CONSTRAINT "deploy_verifications_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 500 AND char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "qa_results" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qa_results_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"change_set_version" integer NOT NULL,
	"change_set" jsonb NOT NULL,
	"result" text NOT NULL,
	"evidence_url" text,
	"note" text NOT NULL,
	"recorded_by" bigint NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_results_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "qa_results_result_ck" CHECK (result IN ('passed', 'failed')),
	CONSTRAINT "qa_results_note_ck" CHECK (char_length(note) BETWEEN 1 AND 2000),
	CONSTRAINT "qa_results_url_ck" CHECK (char_length(evidence_url) <= 500)
);
--> statement-breakpoint
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_counts_ck";--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD COLUMN "merge_commit_sha" text;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD COLUMN "excluded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD COLUMN "excluded_by" bigint;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD COLUMN "exclude_reason" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "change_set_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "released_version" text;--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_qa_result_id_qa_results_id_fk" FOREIGN KEY ("qa_result_id") REFERENCES "public"."qa_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_set_refs_ticket_idx" ON "change_set_refs" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "deploy_verifications_ticket_idx" ON "deploy_verifications" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "qa_results_ticket_idx" ON "qa_results" USING btree ("ticket_id","recorded_at");--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_excluded_by_users_id_fk" FOREIGN KEY ("excluded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_excluded_ck" CHECK ((excluded_at IS NULL) = (exclude_reason IS NULL) AND (excluded_at IS NULL) = (excluded_by IS NULL));--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_reason_ck" CHECK (char_length(exclude_reason) BETWEEN 1 AND 500);--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_sha_ck" CHECK (merge_commit_sha ~ '^[0-9a-f]{40}$');--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_released_version_ck" CHECK (char_length(released_version) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_counts_ck" CHECK (waiting_seconds >= 0 AND time_spent_minutes >= 0 AND reopen_count >= 0 AND change_set_version >= 0);