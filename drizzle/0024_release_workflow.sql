CREATE TABLE "release_plan_deployments" (
	"plan_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"deployment_id" bigint NOT NULL,
	"scope_version" integer NOT NULL,
	"branches" jsonb NOT NULL,
	"evidence" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_plan_deployments_plan_id_deployment_id_pk" PRIMARY KEY("plan_id","deployment_id"),
	CONSTRAINT "release_plan_deployments_scope_ck" CHECK (scope_version >= 1),
	CONSTRAINT "release_plan_deployments_evidence_ck" CHECK (char_length(evidence) BETWEEN 1 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_refs_ck";--> statement-breakpoint
ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_branches_ck";--> statement-breakpoint
ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_version_ck";--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "references" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "kind" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "group_name" text;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "deployment_environment" text;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "promotion" jsonb;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "qa" jsonb;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "scope_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "merge_back_branch" text;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD COLUMN "merge_back" jsonb;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_id_repo_key" UNIQUE("id","repository_id");--> statement-breakpoint
ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_plan_id_repository_id_repository_release_plans_id_repository_id_fk" FOREIGN KEY ("plan_id","repository_id") REFERENCES "public"."repository_release_plans"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_deployment_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "release_plan_deployments_record_idx" ON "release_plan_deployments" USING btree ("deployment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_release_plans_group_key" ON "repository_release_plans" USING btree ("project_id","group_name","repository_id","environment") WHERE group_name IS NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_group_ck" CHECK (char_length(group_name) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_deploy_env_ck" CHECK (char_length(deployment_environment) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_promotion_ck" CHECK (promotion IS NULL OR (kind = 'standard' AND environment = 'prod'));--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_refs_ck" CHECK (char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255
      AND ((kind = 'standard' AND source_branch <> target_branch AND merge_back_branch IS NULL AND merge_back IS NULL)
        OR (kind = 'hotfix' AND environment = 'prod' AND source_branch = target_branch
          AND merge_back_branch IS NOT NULL AND char_length(merge_back_branch) BETWEEN 1 AND 255 AND merge_back_branch <> source_branch AND promotion IS NULL)));--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_branches_ck" CHECK (CASE WHEN jsonb_typeof(branches) = 'array' AND jsonb_typeof("references") = 'array'
      THEN jsonb_array_length(branches) <= 50 AND jsonb_array_length("references") <= 20
        AND jsonb_array_length(branches) + jsonb_array_length("references") >= 1 ELSE false END);--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_version_ck" CHECK (version >= 1 AND scope_version >= 1);
