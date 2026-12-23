CREATE TABLE "agent_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"spec" jsonb NOT NULL,
	"state" text NOT NULL,
	"report" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_jobs_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "local_agents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "local_agents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" bigint NOT NULL,
	"token_id" bigint NOT NULL,
	"info" jsonb NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_agents_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_agent_id_local_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."local_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_agents" ADD CONSTRAINT "local_agents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_agents" ADD CONSTRAINT "local_agents_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_jobs_task_idx" ON "agent_jobs" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX "agent_jobs_agent_idx" ON "agent_jobs" USING btree ("agent_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_jobs_busy" ON "agent_jobs" USING btree ("agent_id") WHERE state IN ('queued','running','stopping');--> statement-breakpoint
CREATE INDEX "local_agents_user_idx" ON "local_agents" USING btree ("user_id","seen_at");
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE ON local_agents, agent_jobs TO unknot_app;
    GRANT USAGE, SELECT ON SEQUENCE local_agents_id_seq, agent_jobs_id_seq TO unknot_app;
  END IF;
END $$;
