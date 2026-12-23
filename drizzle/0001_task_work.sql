CREATE TABLE "task_sources" (
	"project_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	CONSTRAINT "task_sources_project_id_url_pk" PRIMARY KEY("project_id","url")
);
--> statement-breakpoint
CREATE TABLE "task_work_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_work_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"task_id" bigint NOT NULL,
	"actor_id" bigint NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_work_events_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "task_sources" ADD CONSTRAINT "task_sources_project_id_task_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_work_events" ADD CONSTRAINT "task_work_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_work_events" ADD CONSTRAINT "task_work_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_sources_task_idx" ON "task_sources" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_work_events_task_idx" ON "task_work_events" USING btree ("task_id","id");
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, DELETE ON task_sources TO unknot_app;
    GRANT SELECT, INSERT ON task_work_events TO unknot_app;
    GRANT USAGE, SELECT ON SEQUENCE task_work_events_id_seq TO unknot_app;
  END IF;
END $$;
