CREATE TABLE "repository_release_plans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repository_release_plans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"environment" text NOT NULL,
	"source_branch" text NOT NULL,
	"target_branch" text NOT NULL,
	"name" text NOT NULL,
	"notes" text NOT NULL,
	"branches" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_release_plans_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "repository_release_plans_name_key" UNIQUE("project_id","repository_id","environment","name"),
	CONSTRAINT "repository_release_plans_environment_ck" CHECK (environment IN ('stage', 'prod')),
	CONSTRAINT "repository_release_plans_refs_ck" CHECK (char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255 AND source_branch <> target_branch),
	CONSTRAINT "repository_release_plans_text_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(notes) <= 12000),
	CONSTRAINT "repository_release_plans_branches_ck" CHECK (CASE WHEN jsonb_typeof(branches) = 'array' THEN jsonb_array_length(branches) BETWEEN 1 AND 50 ELSE false END),
	CONSTRAINT "repository_release_plans_version_ck" CHECK (version >= 1)
);
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "dev_branch" text;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "stage_branch" text;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "prod_branch" text;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repository_release_plans_created_idx" ON "repository_release_plans" USING btree ("project_id","repository_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_release_branches_ck" CHECK ((dev_branch IS NULL AND stage_branch IS NULL AND prod_branch IS NULL)
        OR (num_nonnulls(dev_branch, stage_branch, prod_branch) = 3
          AND char_length(dev_branch) BETWEEN 1 AND 255 AND char_length(stage_branch) BETWEEN 1 AND 255 AND char_length(prod_branch) BETWEEN 1 AND 255
          AND dev_branch <> stage_branch AND dev_branch <> prod_branch AND stage_branch <> prod_branch));