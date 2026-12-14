CREATE TABLE "cycle_releases" (
	"cycle_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"deployment_record_id" bigint NOT NULL,
	"set_by" bigint NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycle_releases_cycle_id_repository_id_pk" PRIMARY KEY("cycle_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "project_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"label" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"issue_import_mode" text DEFAULT 'off' NOT NULL,
	"issue_import_value" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" bigint,
	CONSTRAINT "project_repositories_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "project_repositories_label_ck" CHECK (char_length(label) BETWEEN 1 AND 30),
	CONSTRAINT "project_repositories_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR (issue_import_value IS NOT NULL AND char_length(issue_import_value) BETWEEN 1 AND 100))),
	CONSTRAINT "project_repositories_version_ck" CHECK (version >= 1),
	CONSTRAINT "project_repositories_removed_ck" CHECK (removed_at IS NULL OR (NOT is_default AND issue_import_mode = 'off'))
);
--> statement-breakpoint
CREATE TABLE "project_repository_owners" (
	"organization_id" bigint NOT NULL,
	"project_repository_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "project_repository_owners_project_repository_id_user_id_pk" PRIMARY KEY("project_repository_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_id_repo_key" UNIQUE("id","repository_id");
--> statement-breakpoint
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_org_id_key" UNIQUE("organization_id","id");
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD COLUMN "repository_id" bigint;
--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD COLUMN "repository_id" bigint;
--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_project_repository_id_project_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","project_repository_id") REFERENCES "public"."project_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "cycle_releases_record_idx" ON "cycle_releases" USING btree ("deployment_record_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_active_key" ON "project_repositories" USING btree ("project_id","repository_id") WHERE removed_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_label_key" ON "project_repositories" USING btree ("project_id",lower(label)) WHERE removed_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_default_key" ON "project_repositories" USING btree ("project_id") WHERE is_default AND removed_at IS NULL;
--> statement-breakpoint
CREATE INDEX "project_repositories_repo_idx" ON "project_repositories" USING btree ("repository_id") WHERE removed_at IS NULL;
--> statement-breakpoint
CREATE INDEX "project_repository_owners_user_idx" ON "project_repository_owners" USING btree ("user_id");
--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository'));
--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment'));
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment'));
--> statement-breakpoint
-- v0.26 기존 값 옮기기(물리 설계 6.3). 옛 컬럼은 다음 배포에서 지운다.
INSERT INTO "project_repositories" ("organization_id", "project_id", "repository_id", "label", "is_default", "issue_import_mode", "issue_import_value")
SELECT p.organization_id, p.id, p.repository_id, left(split_part(r.full_name, '/', 2), 30), true, p.issue_import_mode, p.issue_import_value
FROM "projects" p JOIN "github_repositories" r ON r.id = p.repository_id
WHERE p.repository_id IS NOT NULL;
--> statement-breakpoint
INSERT INTO "cycle_releases" ("cycle_id", "repository_id", "deployment_record_id", "set_by", "set_at")
SELECT c.id, d.repository_id, c.release_record_id, c.release_set_by, c.release_set_at
FROM "cycles" c JOIN "deployment_records" d ON d.id = c.release_record_id
WHERE c.release_record_id IS NOT NULL;
--> statement-breakpoint
UPDATE "change_set_refs" x SET "repository_id" = (
  SELECT t.repository_id FROM "github_transfers" t WHERE t.ticket_id = x.ticket_id
  ORDER BY (t.status = 'linked') DESC, t.created_at DESC, t.id DESC LIMIT 1);
--> statement-breakpoint
UPDATE "deploy_verifications" v SET "repository_id" = COALESCE(
  (SELECT d.repository_id FROM "deployment_records" d WHERE d.id = v.deployment_record_id),
  (SELECT t.repository_id FROM "github_transfers" t WHERE t.ticket_id = v.ticket_id
   ORDER BY (t.status = 'linked') DESC, t.created_at DESC, t.id DESC LIMIT 1));
--> statement-breakpoint
ALTER TABLE "change_set_refs" ALTER COLUMN "repository_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "deploy_verifications" ALTER COLUMN "repository_id" SET NOT NULL;
