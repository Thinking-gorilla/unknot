CREATE TABLE "agent_customer_access" (
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"granted_by" bigint,
	CONSTRAINT "agent_customer_access_user_id_customer_id_pk" PRIMARY KEY("user_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "api_tokens_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"allow_mcp" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_used_via" text,
	"revoked_at" timestamp with time zone,
	"revoked_by" bigint,
	"revoke_reason" text,
	"allowed_cidrs" "cidr"[],
	CONSTRAINT "api_tokens_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "api_tokens_name_ck" CHECK (char_length(name) BETWEEN 1 AND 50),
	CONSTRAINT "api_tokens_prefix_ck" CHECK (char_length(token_prefix) = 12),
	CONSTRAINT "api_tokens_scopes_ck" CHECK (cardinality(scopes) >= 1 AND
                     scopes <@ ARRAY['tickets:read', 'tickets:write', 'notes:write', 'projects:read', 'projects:write']),
	CONSTRAINT "api_tokens_via_ck" CHECK (last_used_via IN ('api', 'mcp')),
	CONSTRAINT "api_tokens_reason_values_ck" CHECK (revoke_reason IN ('manual', 'role_changed', 'deactivated', 'admin_recovered')),
	CONSTRAINT "api_tokens_expiry_ck" CHECK (expires_at > created_at),
	CONSTRAINT "api_tokens_revoke_ck" CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
--> statement-breakpoint
CREATE TABLE "approval_policies" (
	"subtype_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary" text,
	"requested_by" bigint,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	CONSTRAINT "approval_requests_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "approval_requests_status_ck" CHECK (status IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "approval_requests_decided_ck" CHECK ((status = 'pending') = (decided_at IS NULL)),
	CONSTRAINT "approval_requests_reason_ck" CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
	CONSTRAINT "approval_requests_text_ck" CHECK (char_length(summary) BETWEEN 1 AND 5000 AND char_length(decision_reason) BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "assignment_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "assignment_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint,
	"ticket_type" text,
	"team_id" bigint NOT NULL,
	"assignee_user_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_rules_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "assignment_rules_match_key" UNIQUE NULLS NOT DISTINCT("organization_id","project_id","ticket_type"),
	CONSTRAINT "assignment_rules_type_ck" CHECK (ticket_type IN ('incident', 'bug', 'service_request', 'improvement'))
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "attachments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"upload_id" bigint NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"storage_etag" text NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"message_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "attachments_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "attachments_upload_id_unique" UNIQUE("upload_id"),
	CONSTRAINT "attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "attachments_file_name_ck" CHECK (char_length(file_name) BETWEEN 1 AND 255),
	CONSTRAINT "attachments_size_ck" CHECK (size_bytes >= 1),
	CONSTRAINT "attachments_etag_ck" CHECK (char_length(storage_etag) BETWEEN 1 AND 200),
	CONSTRAINT "attachments_visibility_ck" CHECK (visibility IN ('public', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" bigint,
	"via" text DEFAULT 'web' NOT NULL,
	"api_token_id" bigint,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"request_id" text,
	CONSTRAINT "audit_logs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "audit_logs_via_values_ck" CHECK (via IN ('web', 'api', 'mcp', 'system')),
	CONSTRAINT "audit_logs_action_ck" CHECK (char_length(action) BETWEEN 3 AND 60),
	CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel', 'work_channel')),
	CONSTRAINT "audit_logs_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500),
	CONSTRAINT "audit_logs_via_ck" CHECK ((via IN ('api', 'mcp')) = (api_token_id IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "auth_verifications" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "auth_verifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_calendars" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "business_calendars_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Seoul' NOT NULL,
	"hours" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_calendars_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "business_calendars_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "business_calendars_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(timezone) BETWEEN 1 AND 50),
	CONSTRAINT "business_calendars_hours_ck" CHECK (jsonb_typeof(hours) = 'array' AND jsonb_array_length(hours) = 7)
);
--> statement-breakpoint
CREATE TABLE "calendar_holidays" (
	"calendar_id" bigint NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "calendar_holidays_calendar_id_holiday_date_pk" PRIMARY KEY("calendar_id","holiday_date"),
	CONSTRAINT "calendar_holidays_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "change_set_refs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_set_refs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"reason" text NOT NULL,
	"repository_id" bigint NOT NULL,
	"added_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_set_refs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "change_set_refs_kind_ck" CHECK (kind IN ('commit', 'release')),
	CONSTRAINT "change_set_refs_reference_ck" CHECK (char_length(reference) BETWEEN 1 AND 200 AND (kind <> 'commit' OR reference ~ '^[0-9a-f]{7,40}$')),
	CONSTRAINT "change_set_refs_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "channel_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint,
	"payload" jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "channel_deliveries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "channel_deliveries_status_ck" CHECK (status IN ('queued', 'sent', 'failed')),
	CONSTRAINT "channel_deliveries_attempts_ck" CHECK (attempts >= 0),
	CONSTRAINT "channel_deliveries_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "channel_deliveries_dedupe_ck" CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
	CONSTRAINT "channel_deliveries_sent_ck" CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "check_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "check_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"check_run_id" bigint NOT NULL,
	"head_sha" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"conclusion" text,
	"url" text,
	"pr_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "check_runs_repo_run_key" UNIQUE("repository_id","check_run_id"),
	CONSTRAINT "check_runs_status_ck" CHECK (status IN ('queued', 'in_progress', 'completed')),
	CONSTRAINT "check_runs_text_ck" CHECK (char_length(head_sha) BETWEEN 1 AND 64 AND char_length(name) BETWEEN 1 AND 200 AND char_length(conclusion) <= 30 AND char_length(url) <= 500)
);
--> statement-breakpoint
CREATE TABLE "customer_projects" (
	"organization_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	CONSTRAINT "customer_projects_customer_id_project_id_pk" PRIMARY KEY("customer_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"ai_triage_enabled" boolean DEFAULT false NOT NULL,
	"waiting_close_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "customers_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "customers_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "customers_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "customers_close_ck" CHECK (waiting_close_days BETWEEN 2 AND 90)
);
--> statement-breakpoint
CREATE TABLE "cycle_releases" (
	"cycle_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"deployment_record_id" bigint NOT NULL,
	"set_by" bigint NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycle_releases_cycle_id_repository_id_pk" PRIMARY KEY("cycle_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "cycles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cycles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"project_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"scope_confirmed_at" timestamp with time zone,
	"scope_confirmed_by" bigint,
	"scope_reason" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" bigint,
	"release_record_id" bigint,
	"release_set_by" bigint,
	"release_set_at" timestamp with time zone,
	CONSTRAINT "cycles_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "cycles_project_number_key" UNIQUE("project_id","number"),
	CONSTRAINT "cycles_project_id_key" UNIQUE("project_id","id"),
	CONSTRAINT "cycles_number_ck" CHECK (number >= 1),
	CONSTRAINT "cycles_release_ck" CHECK ((release_record_id IS NULL) = (release_set_by IS NULL) AND (release_record_id IS NULL) = (release_set_at IS NULL)),
	CONSTRAINT "cycles_status_ck" CHECK (status IN ('open', 'completed')),
	CONSTRAINT "cycles_completed_ck" CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
	CONSTRAINT "cycles_scope_ck" CHECK ((scope_confirmed_at IS NULL) = (scope_reason IS NULL)),
	CONSTRAINT "cycles_reason_ck" CHECK (char_length(scope_reason) BETWEEN 1 AND 500)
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
	"deployment_record_id" bigint,
	"repository_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_verifications_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deploy_verifications_source_ck" CHECK (source IN ('manual', 'deployment')),
	CONSTRAINT "deploy_verifications_record_ck" CHECK ((source = 'deployment') = (deployment_record_id IS NOT NULL)),
	CONSTRAINT "deploy_verifications_result_ck" CHECK (result IN ('success', 'failed')),
	CONSTRAINT "deploy_verifications_version_ck" CHECK (char_length(version_ref) BETWEEN 1 AND 100),
	CONSTRAINT "deploy_verifications_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 500 AND char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "deployment_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deployment_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"github_deployment_id" bigint,
	"deployment_ref" text,
	"release_version" text,
	"environment" text,
	"is_production" boolean DEFAULT false NOT NULL,
	"result" text NOT NULL,
	"commit_sha" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"rolled_back_at" timestamp with time zone,
	"rolled_back_by_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_records_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deployment_records_repo_external_key" UNIQUE("repository_id","external_id"),
	CONSTRAINT "deployment_records_id_repo_key" UNIQUE("id","repository_id"),
	CONSTRAINT "deployment_records_kind_ck" CHECK (kind IN ('release', 'deployment', 'rollback', 'approval')),
	CONSTRAINT "deployment_records_result_ck" CHECK ((kind = 'release' AND result = 'published') OR (kind IN ('deployment', 'rollback') AND result IN ('success', 'failure')) OR (kind = 'approval' AND result IN ('approved', 'rejected'))),
	CONSTRAINT "deployment_records_rollback_ck" CHECK ((rolled_back_at IS NULL) = (rolled_back_by_id IS NULL)),
	CONSTRAINT "deployment_records_ref_ck" CHECK (char_length(deployment_ref) BETWEEN 1 AND 255),
	CONSTRAINT "deployment_records_text_ck" CHECK (char_length(external_id) BETWEEN 1 AND 100 AND char_length(release_version) <= 100 AND char_length(environment) <= 100 AND char_length(commit_sha) <= 64 AND char_length(url) <= 500)
);
--> statement-breakpoint
CREATE TABLE "deployment_ticket_links" (
	"deployment_record_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	CONSTRAINT "deployment_ticket_links_deployment_record_id_ticket_id_pk" PRIMARY KEY("deployment_record_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "direct_conversations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "direct_conversations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"participant_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_conversations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "direct_conversations_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "direct_conversations_participants_key" UNIQUE("organization_id","participant_key")
);
--> statement-breakpoint
CREATE TABLE "direct_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "direct_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" bigint NOT NULL,
	"author_id" bigint NOT NULL,
	"client_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "direct_messages_conversation_id_key" UNIQUE("conversation_id","id"),
	CONSTRAINT "direct_messages_client_key" UNIQUE("conversation_id","author_id","client_id"),
	CONSTRAINT "direct_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "direct_participants" (
	"organization_id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"last_read_message_id" bigint,
	CONSTRAINT "direct_participants_conversation_id_user_id_pk" PRIMARY KEY("conversation_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "github_accounts" (
	"organization_id" bigint NOT NULL,
	"login" text NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "github_accounts_organization_id_login_pk" PRIMARY KEY("organization_id","login"),
	CONSTRAINT "github_accounts_org_user_key" UNIQUE("organization_id","user_id"),
	CONSTRAINT "github_accounts_login_ck" CHECK (char_length(login) BETWEEN 1 AND 100 AND login = lower(login))
);
--> statement-breakpoint
CREATE TABLE "github_installations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_installations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_id" bigint NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"connected_by" bigint NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_installations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_installations_installation_id_unique" UNIQUE("installation_id"),
	CONSTRAINT "github_installations_login_ck" CHECK (char_length(account_login) BETWEEN 1 AND 100),
	CONSTRAINT "github_installations_type_ck" CHECK (account_type IN ('Organization', 'User')),
	CONSTRAINT "github_installations_status_ck" CHECK (status IN ('active', 'suspended', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "github_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_ref" bigint NOT NULL,
	"repo_id" bigint NOT NULL,
	"full_name" text NOT NULL,
	"is_private" boolean NOT NULL,
	"accessible" boolean DEFAULT true NOT NULL,
	"allowed" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_repositories_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_repositories_installation_repo_key" UNIQUE("installation_ref","repo_id"),
	CONSTRAINT "github_repositories_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "github_repositories_name_ck" CHECK (char_length(full_name) BETWEEN 3 AND 200)
);
--> statement-breakpoint
CREATE TABLE "github_setup_states" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_setup_states_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"state_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "github_setup_states_state_hash_unique" UNIQUE("state_hash"),
	CONSTRAINT "github_setup_states_hash_ck" CHECK (char_length(state_hash) = 64)
);
--> statement-breakpoint
CREATE TABLE "github_transfers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_transfers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"request_key" text NOT NULL,
	"triage_run_id" bigint,
	"routing_reason" text,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"reconciled_at" timestamp with time zone,
	"reconcile_candidates" integer,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"issue_state_reason" text,
	"issue_synced_at" timestamp with time zone,
	"link_kind" text,
	"linked_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_transfers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_transfers_marker_unique" UNIQUE("marker"),
	CONSTRAINT "github_transfers_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'not_created', 'needs_review', 'unlinked')),
	CONSTRAINT "github_transfers_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "github_transfers_link_ck" CHECK (link_kind IN ('created', 'reconciled', 'manual')),
	CONSTRAINT "github_transfers_linked_ck" CHECK (status NOT IN ('linked', 'unlinked') OR (issue_number IS NOT NULL AND issue_url IS NOT NULL AND linked_at IS NOT NULL)),
	CONSTRAINT "github_transfers_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "github_transfers_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536),
	CONSTRAINT "github_transfers_message_ck" CHECK (char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);
--> statement-breakpoint
CREATE TABLE "inbound_mails" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "inbound_mails_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" bigint NOT NULL,
	"message_id" text NOT NULL,
	"from_email" text NOT NULL,
	"from_name" text,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"reply_token_hash" text,
	"in_reply_to" text,
	"auth_result" text NOT NULL,
	"auto_kind" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"hold_reason" text,
	"ticket_id" bigint,
	"ticket_message_id" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reviewed_by" bigint,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "inbound_mails_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "inbound_mails_mailbox_message_key" UNIQUE("mailbox_id","message_id"),
	CONSTRAINT "inbound_mails_status_ck" CHECK (status IN ('received', 'ticket_created', 'reply_added', 'held', 'ignored')),
	CONSTRAINT "inbound_mails_hold_ck" CHECK ((status = 'held') = (hold_reason IS NOT NULL) AND (hold_reason IS NULL OR hold_reason IN ('auth_failed', 'no_reference', 'token_invalid', 'token_expired', 'ticket_closed', 'sender_mismatch', 'sender_not_allowed', 'rate_limited'))),
	CONSTRAINT "inbound_mails_auth_ck" CHECK (auth_result IN ('pass', 'fail', 'none')),
	CONSTRAINT "inbound_mails_auto_ck" CHECK (auto_kind IN ('auto_reply', 'bounce', 'bulk')),
	CONSTRAINT "inbound_mails_text_ck" CHECK (char_length(message_id) BETWEEN 1 AND 500 AND char_length(from_email) BETWEEN 3 AND 254 AND char_length(from_name) <= 200 AND char_length(subject) BETWEEN 1 AND 500 AND char_length(body) <= 20000 AND char_length(in_reply_to) <= 500 AND char_length(review_note) <= 500)
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "invitations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"customer_id" bigint,
	"team_id" bigint,
	"token_nonce" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invited_by" bigint NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_user_id" bigint,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "invitations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invitations_email_ck" CHECK (char_length(email) BETWEEN 3 AND 254),
	CONSTRAINT "invitations_role_ck" CHECK (role IN ('admin', 'agent', 'member', 'customer_admin', 'customer')),
	CONSTRAINT "invitations_customer_role_ck" CHECK ((role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)),
	CONSTRAINT "invitations_team_ck" CHECK (team_id IS NULL OR role IN ('admin', 'agent')),
	CONSTRAINT "invitations_accept_ck" CHECK ((accepted_at IS NULL) = (accepted_user_id IS NULL)),
	CONSTRAINT "invitations_end_ck" CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
--> statement-breakpoint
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
CREATE TABLE "login_throttles" (
	"scope" text NOT NULL,
	"key_hash" text NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"last_failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_allowed_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	CONSTRAINT "login_throttles_scope_key_hash_pk" PRIMARY KEY("scope","key_hash"),
	CONSTRAINT "login_throttles_scope_ck" CHECK (scope IN ('account', 'source', 'account_source')),
	CONSTRAINT "login_throttles_count_ck" CHECK (failed_count >= 0)
);
--> statement-breakpoint
CREATE TABLE "mail_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mail_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"to_email" text NOT NULL,
	"invitation_id" bigint,
	"password_reset_id" bigint,
	"ticket_id" bigint,
	"detail" jsonb,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "mail_deliveries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "mail_deliveries_kind_ck" CHECK (kind IN ('invitation', 'password_reset', 'admin_notice', 'ticket_notice')),
	CONSTRAINT "mail_deliveries_email_ck" CHECK (char_length(to_email) BETWEEN 3 AND 254),
	CONSTRAINT "mail_deliveries_status_ck" CHECK (status IN ('queued', 'sent', 'failed')),
	CONSTRAINT "mail_deliveries_attempts_ck" CHECK (attempts >= 0),
	CONSTRAINT "mail_deliveries_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "mail_deliveries_target_ck" CHECK ((kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'admin_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NULL AND detail IS NOT NULL) OR
    (kind = 'ticket_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NOT NULL AND detail IS NOT NULL)),
	CONSTRAINT "mail_deliveries_sent_ck" CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "mailboxes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mailboxes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"address" text NOT NULL,
	"customer_id" bigint,
	"accept_guests" boolean DEFAULT false NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailboxes_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "mailboxes_address_key" UNIQUE("address"),
	CONSTRAINT "mailboxes_address_ck" CHECK (char_length(address) BETWEEN 3 AND 254 AND address = lower(address)),
	CONSTRAINT "mailboxes_secret_version_ck" CHECK (secret_version >= 1)
);
--> statement-breakpoint
CREATE TABLE "message_mentions" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "message_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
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
CREATE TABLE "notification_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	"url_sealed" text NOT NULL,
	"url_host" text NOT NULL,
	"secret_sealed" text,
	"events" text[] NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"auto_disabled_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"last_failed_at" timestamp with time zone,
	"last_error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "notification_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "notification_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "notification_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60),
	CONSTRAINT "notification_channels_format_ck" CHECK (format IN ('slack', 'json') AND (format = 'json') = (secret_sealed IS NOT NULL)),
	CONSTRAINT "notification_channels_host_ck" CHECK (char_length(url_host) BETWEEN 1 AND 255),
	CONSTRAINT "notification_channels_events_ck" CHECK (cardinality(events) BETWEEN 1 AND 10 AND events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]),
	CONSTRAINT "notification_channels_failures_ck" CHECK (consecutive_failures >= 0 AND version >= 1),
	CONSTRAINT "notification_channels_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "notification_channels_disabled_ck" CHECK (auto_disabled_at IS NULL OR NOT is_active),
	CONSTRAINT "notification_channels_archived_ck" CHECK (archived_at IS NULL OR NOT is_active)
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"email" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_settings_user_id_kind_pk" PRIMARY KEY("user_id","kind"),
	CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint,
	"task_id" bigint,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'))
);
--> statement-breakpoint
CREATE TABLE "ola_policies" (
	"team_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"target_minutes" integer NOT NULL,
	"calendar_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ola_policies_target_ck" CHECK (target_minutes BETWEEN 1 AND 525600)
);
--> statement-breakpoint
CREATE TABLE "ola_spans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ola_spans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"team_id" bigint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"target_minutes" integer,
	"due_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "ola_spans_end_ck" CHECK ((ended_at IS NULL) = (end_reason IS NULL) AND (ended_at IS NULL OR ended_at >= started_at)),
	CONSTRAINT "ola_spans_reason_ck" CHECK (end_reason IN ('handoff', 'unassigned', 'resolved', 'closed')),
	CONSTRAINT "ola_spans_due_ck" CHECK ((target_minutes IS NULL) = (due_at IS NULL))
);
--> statement-breakpoint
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
CREATE TABLE "organizations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "organizations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Seoul' NOT NULL,
	"waiting_reminder_days" integer DEFAULT 7 NOT NULL,
	"waiting_close_days" integer DEFAULT 14 NOT NULL,
	"reopen_request_days" integer DEFAULT 14 NOT NULL,
	"request_config_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "organizations_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "organizations_timezone_ck" CHECK (char_length(timezone) BETWEEN 1 AND 50),
	CONSTRAINT "organizations_reminder_ck" CHECK (waiting_reminder_days BETWEEN 1 AND 60),
	CONSTRAINT "organizations_close_ck" CHECK (waiting_close_days BETWEEN 2 AND 90 AND waiting_close_days > waiting_reminder_days),
	CONSTRAINT "organizations_reopen_ck" CHECK (reopen_request_days BETWEEN 1 AND 90)
);
--> statement-breakpoint
CREATE TABLE "password_resets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "password_resets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"token_nonce" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "password_resets_token_hash_unique" UNIQUE("token_hash")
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
CREATE TABLE "project_automation_runs" (
	"ticket_id" bigint NOT NULL,
	"event" text NOT NULL,
	"revision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_automation_runs_ticket_id_event_revision_pk" PRIMARY KEY("ticket_id","event","revision")
);
--> statement-breakpoint
CREATE TABLE "project_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"github_project_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"item_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"registered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_items_transfer_project_key" UNIQUE("transfer_id","github_project_id"),
	CONSTRAINT "project_items_status_ck" CHECK (status IN ('queued', 'registered', 'failed') AND (status <> 'registered' OR item_id IS NOT NULL)),
	CONSTRAINT "project_items_text_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100 AND char_length(item_id) <= 100 AND char_length(error_message) <= 500)
);
--> statement-breakpoint
CREATE TABLE "project_members" (
	"project_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id"),
	CONSTRAINT "project_members_role_ck" CHECK (role IN ('owner', 'member'))
);
--> statement-breakpoint
CREATE TABLE "project_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"label" text NOT NULL,
	"routing_notes" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"issue_import_mode" text DEFAULT 'off' NOT NULL,
	"issue_import_value" text,
	"dev_branch" text,
	"stage_branch" text,
	"prod_branch" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" bigint,
	CONSTRAINT "project_repositories_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "project_repositories_label_ck" CHECK (char_length(label) BETWEEN 1 AND 30),
	CONSTRAINT "project_repositories_routing_notes_ck" CHECK (char_length(routing_notes) <= 1000),
	CONSTRAINT "project_repositories_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR (issue_import_value IS NOT NULL AND char_length(issue_import_value) BETWEEN 1 AND 100))),
	CONSTRAINT "project_repositories_version_ck" CHECK (version >= 1),
	CONSTRAINT "project_repositories_release_branches_ck" CHECK ((dev_branch IS NULL AND stage_branch IS NULL AND prod_branch IS NULL)
        OR (num_nonnulls(dev_branch, stage_branch, prod_branch) = 3
          AND char_length(dev_branch) BETWEEN 1 AND 255 AND char_length(stage_branch) BETWEEN 1 AND 255 AND char_length(prod_branch) BETWEEN 1 AND 255
          AND dev_branch <> stage_branch AND dev_branch <> prod_branch AND stage_branch <> prod_branch)),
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
CREATE TABLE "projects" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "projects_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"description" text,
	"goal" text,
	"target_date" date,
	"qa_date" date,
	"release_date" date,
	"version" integer DEFAULT 1 NOT NULL,
	"repository_id" bigint,
	"github_project_id" text,
	"issue_import_mode" text DEFAULT 'off' NOT NULL,
	"issue_import_value" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "projects_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "projects_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "projects_github_project_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100),
	CONSTRAINT "projects_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR char_length(issue_import_value) BETWEEN 1 AND 100)),
	CONSTRAINT "projects_description_ck" CHECK (char_length(description) <= 2000),
	CONSTRAINT "projects_goal_ck" CHECK (char_length(goal) <= 500),
	CONSTRAINT "projects_version_ck" CHECK (version >= 1)
);
--> statement-breakpoint
CREATE TABLE "pull_request_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pull_request_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"merged_at" timestamp with time zone,
	"merge_commit_sha" text,
	"excluded_at" timestamp with time zone,
	"excluded_by" bigint,
	"exclude_reason" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_links_transfer_pr_key" UNIQUE("transfer_id","pr_number"),
	CONSTRAINT "pull_request_links_state_ck" CHECK (state IN ('open', 'closed', 'merged')),
	CONSTRAINT "pull_request_links_merged_ck" CHECK ((state = 'merged') = (merged_at IS NOT NULL)),
	CONSTRAINT "pull_request_links_excluded_ck" CHECK ((excluded_at IS NULL) = (exclude_reason IS NULL) AND (excluded_at IS NULL) = (excluded_by IS NULL)),
	CONSTRAINT "pull_request_links_reason_ck" CHECK (char_length(exclude_reason) BETWEEN 1 AND 500),
	CONSTRAINT "pull_request_links_sha_ck" CHECK (merge_commit_sha ~ '^[0-9a-f]{40}$')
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
CREATE TABLE "rate_limit_buckets" (
	"scope" text NOT NULL,
	"key_hash" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_buckets_scope_key_hash_window_start_pk" PRIMARY KEY("scope","key_hash","window_start"),
	CONSTRAINT "rate_limit_buckets_scope_ck" CHECK (scope IN ('public_form_source', 'public_form', 'widget_source', 'widget_project', 'auth_source', 'password_reset_account', 'api_token',
                                     'public_upload_source', 'public_upload_form', 'public_read_source')),
	CONSTRAINT "rate_limit_buckets_count_ck" CHECK (count >= 0)
);
--> statement-breakpoint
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
CREATE TABLE "reply_drafts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reply_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"body" text NOT NULL,
	"created_by" bigint NOT NULL,
	"api_token_id" bigint,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"message_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reply_drafts_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "reply_drafts_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "reply_drafts_status_ck" CHECK (status IN ('pending', 'approved', 'discarded')),
	CONSTRAINT "reply_drafts_decided_ck" CHECK ((status = 'pending') = (decided_at IS NULL) AND (status = 'pending') = (decided_by IS NULL)),
	CONSTRAINT "reply_drafts_message_ck" CHECK ((status = 'approved') = (message_id IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "reply_templates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reply_templates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" bigint,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"updated_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by" bigint,
	CONSTRAINT "reply_templates_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "reply_templates_scope_ck" CHECK (scope IN ('shared', 'personal') AND (scope = 'personal') = (owner_user_id IS NOT NULL)),
	CONSTRAINT "reply_templates_name_ck" CHECK (char_length(name) BETWEEN 1 AND 80),
	CONSTRAINT "reply_templates_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "reply_templates_version_ck" CHECK (version >= 1)
);
--> statement-breakpoint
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
	"references" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"kind" text DEFAULT 'standard' NOT NULL,
	"group_name" text,
	"deployment_environment" text,
	"promotion" jsonb,
	"qa" jsonb,
	"scope_version" integer DEFAULT 1 NOT NULL,
	"merge_back_branch" text,
	"merge_back" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_release_plans_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "repository_release_plans_name_key" UNIQUE("project_id","repository_id","environment","name"),
	CONSTRAINT "repository_release_plans_id_repo_key" UNIQUE("id","repository_id"),
	CONSTRAINT "repository_release_plans_environment_ck" CHECK (environment IN ('stage', 'prod')),
	CONSTRAINT "repository_release_plans_refs_ck" CHECK (char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255
      AND ((kind = 'standard' AND source_branch <> target_branch AND merge_back_branch IS NULL AND merge_back IS NULL)
        OR (kind = 'hotfix' AND environment = 'prod' AND source_branch = target_branch
          AND merge_back_branch IS NOT NULL AND char_length(merge_back_branch) BETWEEN 1 AND 255 AND merge_back_branch <> source_branch AND promotion IS NULL))),
	CONSTRAINT "repository_release_plans_text_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(notes) <= 12000),
	CONSTRAINT "repository_release_plans_branches_ck" CHECK (CASE WHEN jsonb_typeof(branches) = 'array' AND jsonb_typeof("references") = 'array'
      THEN jsonb_array_length(branches) <= 50 AND jsonb_array_length("references") <= 20
        AND jsonb_array_length(branches) + jsonb_array_length("references") >= 1 ELSE false END),
	CONSTRAINT "repository_release_plans_version_ck" CHECK (version >= 1 AND scope_version >= 1),
	CONSTRAINT "repository_release_plans_group_ck" CHECK (char_length(group_name) BETWEEN 1 AND 100),
	CONSTRAINT "repository_release_plans_deploy_env_ck" CHECK (char_length(deployment_environment) BETWEEN 1 AND 100),
	CONSTRAINT "repository_release_plans_promotion_ck" CHECK (promotion IS NULL OR (kind = 'standard' AND environment = 'prod'))
);
--> statement-breakpoint
CREATE TABLE "request_forms" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "request_forms_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"fixed_type" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_forms_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "request_forms_slug_unique" UNIQUE("slug"),
	CONSTRAINT "request_forms_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "request_forms_org_customer_id_key" UNIQUE("organization_id","customer_id","id"),
	CONSTRAINT "request_forms_slug_ck" CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,49}$'),
	CONSTRAINT "request_forms_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "request_forms_type_ck" CHECK (fixed_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "request_forms_version_ck" CHECK (version >= 1)
);
--> statement-breakpoint
CREATE TABLE "request_keys" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "request_keys_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"message_id" bigint,
	"draft_id" bigint,
	"task_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_keys_user_key" UNIQUE("user_id","idempotency_key"),
	CONSTRAINT "request_keys_key_ck" CHECK (char_length(idempotency_key) BETWEEN 8 AND 100),
	CONSTRAINT "request_keys_result_ck" CHECK (num_nonnulls(message_id, draft_id, task_id) = 1)
);
--> statement-breakpoint
CREATE TABLE "request_type_settings" (
	"organization_id" bigint NOT NULL,
	"ticket_type" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"required_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conditional_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_type_settings_organization_id_ticket_type_pk" PRIMARY KEY("organization_id","ticket_type"),
	CONSTRAINT "request_type_settings_type_ck" CHECK (ticket_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "request_type_settings_visibility_ck" CHECK (visibility IN ('public', 'portal', 'staff')),
	CONSTRAINT "request_type_settings_required_ck" CHECK (jsonb_typeof(required_fields) = 'array')
);
--> statement-breakpoint
CREATE TABLE "resolution_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "resolution_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"customer_id" bigint,
	"enabled" boolean NOT NULL,
	"days" integer NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resolution_policies_scope_key" UNIQUE NULLS NOT DISTINCT("organization_id","customer_id"),
	CONSTRAINT "resolution_policies_days_ck" CHECK (days BETWEEN 1 AND 90)
);
--> statement-breakpoint
CREATE TABLE "security_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "security_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"user_id" bigint,
	"api_token_id" bigint,
	"account_key_hash" text,
	"source_key_hash" text,
	"detail" jsonb,
	CONSTRAINT "security_events_kind_ck" CHECK (kind IN ('login_failed', 'reauth_failed',
                                                 'token_rejected', 'token_scope_denied', 'token_action_denied',
                                                 'token_source_denied', 'out_of_scope_access'))
);
--> statement-breakpoint
CREATE TABLE "service_subtypes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_subtypes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "service_subtypes_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "service_subtypes_org_code_key" UNIQUE("organization_id","code"),
	CONSTRAINT "service_subtypes_code_ck" CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$'),
	CONSTRAINT "service_subtypes_name_ck" CHECK (char_length(name) BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE "sla_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"calendar_id" bigint NOT NULL,
	"targets" jsonb NOT NULL,
	"warn_percent" integer DEFAULT 80 NOT NULL,
	"pause_on_waiting" boolean DEFAULT true NOT NULL,
	"escalation_team_id" bigint,
	"escalation_user_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_policies_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "sla_policies_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "sla_policies_warn_ck" CHECK (warn_percent BETWEEN 50 AND 95)
);
--> statement-breakpoint
CREATE TABLE "stage_confirmations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stage_confirmations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"cycle_id" bigint NOT NULL,
	"stage" text NOT NULL,
	"reason" text NOT NULL,
	"confirmed_by" bigint NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stage_confirmations_cycle_stage_key" UNIQUE("cycle_id","stage"),
	CONSTRAINT "stage_confirmations_stage_ck" CHECK (stage IN ('qa', 'release', 'notice')),
	CONSTRAINT "stage_confirmations_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submissions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"form_id" bigint,
	"user_id" bigint,
	"widget_id" bigint,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submissions_ticket_id_unique" UNIQUE("ticket_id"),
	CONSTRAINT "submissions_key_ck" CHECK (char_length(idempotency_key) BETWEEN 8 AND 100),
	CONSTRAINT "submissions_scope_ck" CHECK (num_nonnulls(form_id, user_id, widget_id) = 1)
);
--> statement-breakpoint
CREATE TABLE "task_issue_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_issue_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"assignee_login" text,
	"sync_paused_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"synced_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_issue_links_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "task_issue_links_marker_unique" UNIQUE("marker"),
	CONSTRAINT "task_issue_links_origin_ck" CHECK (origin IN ('created', 'imported')),
	CONSTRAINT "task_issue_links_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'needs_review', 'not_created', 'disconnected')),
	CONSTRAINT "task_issue_links_linked_ck" CHECK (status <> 'linked' OR issue_number IS NOT NULL),
	CONSTRAINT "task_issue_links_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "task_issue_links_text_ck" CHECK (char_length(title) BETWEEN 1 AND 256 AND char_length(body) <= 20000 AND char_length(marker) <= 100 AND char_length(issue_url) <= 500
          AND char_length(assignee_login) <= 100 AND char_length(sync_paused_reason) <= 200 AND char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tasks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"project_id" bigint NOT NULL,
	"cycle_id" bigint,
	"parent_ticket_id" bigint,
	"predecessor_id" bigint,
	"title" text NOT NULL,
	"description" text,
	"assignee_user_id" bigint,
	"start_date" date,
	"due_date" date,
	"status" text DEFAULT 'todo' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "tasks_project_id_key" UNIQUE("project_id","id"),
	CONSTRAINT "tasks_title_ck" CHECK (char_length(title) BETWEEN 1 AND 200),
	CONSTRAINT "tasks_description_ck" CHECK (char_length(description) <= 5000),
	CONSTRAINT "tasks_status_ck" CHECK (status IN ('todo', 'in_progress', 'done')),
	CONSTRAINT "tasks_progress_ck" CHECK (progress BETWEEN 0 AND 100 AND (status <> 'done' OR progress = 100)),
	CONSTRAINT "tasks_dates_ck" CHECK (due_date >= start_date),
	CONSTRAINT "tasks_version_ck" CHECK (version >= 1),
	CONSTRAINT "tasks_predecessor_ck" CHECK ("tasks"."predecessor_id" <> "tasks"."id")
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"organization_id" bigint NOT NULL,
	"team_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "team_members_team_id_user_id_pk" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "teams_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "teams_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "teams_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "teams_name_ck" CHECK (char_length(name) BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE "ticket_counters" (
	"organization_id" bigint PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ticket_counters_number_ck" CHECK (last_number >= 0)
);
--> statement-breakpoint
CREATE TABLE "ticket_deadlines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_deadlines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"policy_id" bigint NOT NULL,
	"policy_version" integer NOT NULL,
	"target_minutes" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"paused_minutes" integer DEFAULT 0 NOT NULL,
	"paused_at" timestamp with time zone,
	"warn_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"met_at" timestamp with time zone,
	"warned_at" timestamp with time zone,
	"breached_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_deadlines_ticket_kind_key" UNIQUE("ticket_id","kind"),
	CONSTRAINT "ticket_deadlines_kind_ck" CHECK (kind IN ('response', 'resolution')),
	CONSTRAINT "ticket_deadlines_minutes_ck" CHECK (target_minutes > 0 AND paused_minutes >= 0),
	CONSTRAINT "ticket_deadlines_order_ck" CHECK (warn_at <= due_at)
);
--> statement-breakpoint
CREATE TABLE "ticket_dispositions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_dispositions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"evidence" text NOT NULL,
	"customer_message" text,
	"primary_ticket_id" bigint,
	"approval_request_id" bigint,
	"decided_by" bigint NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_dispositions_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_dispositions_reason_ck" CHECK (reason IN ('already_fixed', 'config_change', 'duplicate', 'cannot_reproduce', 'approval_rejected', 'withdrawn', 'invalid')),
	CONSTRAINT "ticket_dispositions_message_ck" CHECK ((reason = 'invalid') = (customer_message IS NULL)),
	CONSTRAINT "ticket_dispositions_primary_ck" CHECK ((reason = 'duplicate') = (primary_ticket_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_approval_ck" CHECK ((reason = 'approval_rejected') = (approval_request_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 2000 AND char_length(customer_message) BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE TABLE "ticket_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"is_public" boolean NOT NULL,
	"actor_user_id" bigint,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked',
                   'relation_added', 'relation_removed', 'disposition_recorded', 'approval_requested', 'approval_decided'))
);
--> statement-breakpoint
CREATE TABLE "ticket_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"author_user_id" bigint,
	"visibility" text NOT NULL,
	"purpose" text NOT NULL,
	"body" text NOT NULL,
	"via" text DEFAULT 'web' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_messages_visibility_ck" CHECK (visibility IN ('public', 'internal')),
	CONSTRAINT "ticket_messages_purpose_ck" CHECK (purpose IN ('reply', 'note', 'waiting', 'resolution', 'reopen', 'reopen_request', 'system')),
	CONSTRAINT "ticket_messages_note_ck" CHECK ((purpose = 'note') = (visibility = 'internal')),
	CONSTRAINT "ticket_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "ticket_messages_via_ck" CHECK (via IN ('web', 'api', 'mcp', 'system', 'email'))
);
--> statement-breakpoint
CREATE TABLE "ticket_participants" (
	"ticket_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "ticket_participants_ticket_id_user_id_pk" PRIMARY KEY("ticket_id","user_id"),
	CONSTRAINT "ticket_participants_role_ck" CHECK (role IN ('requester', 'participant'))
);
--> statement-breakpoint
CREATE TABLE "ticket_relations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_relations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"target_ticket_id" bigint NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_relations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_relations_kind_ck" CHECK (kind IN ('related', 'duplicate')),
	CONSTRAINT "ticket_relations_self_ck" CHECK (ticket_id <> target_ticket_id)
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
CREATE TABLE "ticket_satisfaction" (
	"ticket_id" bigint NOT NULL,
	"reopen_count" integer NOT NULL,
	"submitted_by" bigint NOT NULL,
	"rating" integer NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_satisfaction_ticket_id_reopen_count_pk" PRIMARY KEY("ticket_id","reopen_count"),
	CONSTRAINT "ticket_satisfaction_rating_ck" CHECK ("ticket_satisfaction"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "ticket_satisfaction_comment_ck" CHECK (char_length("ticket_satisfaction"."comment") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "ticket_views" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_views_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"team_id" bigint,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_views_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_views_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60),
	CONSTRAINT "ticket_views_filters_ck" CHECK (jsonb_typeof(filters) = 'object')
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tickets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"customer_id" bigint,
	"project_id" bigint,
	"channel" text NOT NULL,
	"form_id" bigint,
	"type" text NOT NULL,
	"intake_type" text NOT NULL,
	"subtype_id" bigint,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"environment" text,
	"repro_steps" text,
	"expected_result" text,
	"done_criteria" text,
	"status" text DEFAULT 'new' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"requester_user_id" bigint,
	"requester_contact" text NOT NULL,
	"reply_email" text,
	"reply_token_hash" text,
	"urgency" text DEFAULT 'medium' NOT NULL,
	"impact" text DEFAULT 'medium' NOT NULL,
	"priority" text DEFAULT 'p3' NOT NULL,
	"team_id" bigint,
	"assignee_user_id" bigint,
	"cycle_id" bigint,
	"task_id" bigint,
	"first_assigned_at" timestamp with time zone,
	"intake_reviewed_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"first_response_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	"waiting_since" timestamp with time zone,
	"waiting_seconds" integer DEFAULT 0 NOT NULL,
	"reminder_sent_at" timestamp with time zone,
	"time_spent_minutes" integer DEFAULT 0 NOT NULL,
	"estimated_minutes" integer,
	"change_set_version" integer DEFAULT 0 NOT NULL,
	"released_version" text,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"reopen_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "tickets_reply_token_key" UNIQUE("reply_token_hash"),
	CONSTRAINT "tickets_org_number_key" UNIQUE("organization_id","number"),
	CONSTRAINT "tickets_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "tickets_project_id_key" UNIQUE("project_id","id"),
	CONSTRAINT "tickets_number_ck" CHECK (number >= 1),
	CONSTRAINT "tickets_urgency_ck" CHECK (urgency IN ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "tickets_impact_ck" CHECK (impact IN ('low', 'medium', 'high')),
	CONSTRAINT "tickets_priority_ck" CHECK (priority IN ('p1', 'p2', 'p3', 'p4')),
	CONSTRAINT "tickets_close_reason_ck" CHECK (close_reason IN ('confirmed', 'staff_closed', 'no_response')),
	CONSTRAINT "tickets_closed_ck" CHECK ((status = 'closed') = (closed_at IS NOT NULL AND close_reason IS NOT NULL)),
	CONSTRAINT "tickets_resolved_ck" CHECK (status NOT IN ('resolved', 'closed') OR resolved_at IS NOT NULL OR close_reason = 'no_response'),
	CONSTRAINT "tickets_waiting_ck" CHECK ((status = 'waiting_for_requester') = (waiting_since IS NOT NULL)),
	CONSTRAINT "tickets_counts_ck" CHECK (waiting_seconds >= 0 AND time_spent_minutes >= 0 AND reopen_count >= 0 AND change_set_version >= 0),
	CONSTRAINT "tickets_estimated_minutes_ck" CHECK ("tickets"."estimated_minutes" > 0),
	CONSTRAINT "tickets_released_version_ck" CHECK (char_length(released_version) BETWEEN 1 AND 100),
	CONSTRAINT "tickets_cycle_ck" CHECK (cycle_id IS NULL OR project_id IS NOT NULL),
	CONSTRAINT "tickets_task_ck" CHECK (task_id IS NULL OR project_id IS NOT NULL),
	CONSTRAINT "tickets_channel_values_ck" CHECK (channel IN ('portal', 'public_form', 'widget', 'email', 'api', 'monitoring')),
	CONSTRAINT "tickets_type_ck" CHECK (type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "tickets_intake_type_ck" CHECK (intake_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "tickets_title_ck" CHECK (char_length(title) BETWEEN 1 AND 200),
	CONSTRAINT "tickets_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "tickets_environment_ck" CHECK (char_length(environment) <= 2000),
	CONSTRAINT "tickets_repro_ck" CHECK (char_length(repro_steps) <= 5000),
	CONSTRAINT "tickets_expected_ck" CHECK (char_length(expected_result) <= 2000),
	CONSTRAINT "tickets_done_ck" CHECK (char_length(done_criteria) <= 2000),
	CONSTRAINT "tickets_status_ck" CHECK (status IN ('new', 'in_progress', 'waiting_for_requester', 'resolved', 'closed')),
	CONSTRAINT "tickets_version_ck" CHECK (version >= 1),
	CONSTRAINT "tickets_contact_values_ck" CHECK (requester_contact IN ('account', 'email', 'none')),
	CONSTRAINT "tickets_reply_email_ck" CHECK (char_length(reply_email) BETWEEN 3 AND 254),
	CONSTRAINT "tickets_subtype_ck" CHECK ((type = 'service_request') = (subtype_id IS NOT NULL)),
	CONSTRAINT "tickets_contact_ck" CHECK ((requester_contact = 'account' AND requester_user_id IS NOT NULL AND reply_email IS NULL) OR
    (requester_contact = 'email'   AND requester_user_id IS NULL     AND reply_email IS NOT NULL) OR
    (requester_contact = 'none'    AND requester_user_id IS NULL     AND reply_email IS NULL)),
	CONSTRAINT "tickets_channel_ck" CHECK ((channel = 'portal'      AND requester_contact = 'account') OR
    (channel = 'api'         AND requester_contact = 'account') OR
    (channel = 'public_form' AND requester_contact = 'email' AND form_id IS NOT NULL) OR
    (channel = 'widget'      AND customer_id IS NOT NULL AND form_id IS NOT NULL AND requester_contact IN ('email', 'none')) OR
    (channel = 'email'       AND requester_contact IN ('account', 'email')) OR
    (channel = 'monitoring'  AND requester_contact = 'none'))
);
--> statement-breakpoint
CREATE TABLE "time_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "time_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"work_date" date NOT NULL,
	"minutes" integer NOT NULL,
	"phase" text,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" bigint,
	CONSTRAINT "time_entries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "time_entries_minutes_ck" CHECK (minutes BETWEEN 1 AND 1440),
	CONSTRAINT "time_entries_phase_ck" CHECK (phase IN ('analysis', 'implementation', 'verification', 'deployment', 'other')),
	CONSTRAINT "time_entries_note_ck" CHECK (char_length(note) BETWEEN 1 AND 500),
	CONSTRAINT "time_entries_void_ck" CHECK ((voided_at IS NULL) = (voided_by IS NULL))
);
--> statement-breakpoint
CREATE TABLE "transfer_previews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "transfer_previews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"ticket_version" integer NOT NULL,
	"triage_run_id" bigint,
	"routing_reason" text,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfer_previews_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "transfer_previews_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "transfer_previews_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536)
);
--> statement-breakpoint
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
	"analysis" jsonb,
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
CREATE TABLE "uploads" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "uploads_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"form_id" bigint,
	"uploader_user_id" bigint,
	"claim_hash" text,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uploads_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "uploads_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "uploads_file_name_ck" CHECK (char_length(file_name) BETWEEN 1 AND 255),
	CONSTRAINT "uploads_content_type_ck" CHECK (char_length(content_type) BETWEEN 1 AND 100),
	CONSTRAINT "uploads_size_ck" CHECK (size_bytes BETWEEN 1 AND 10485760),
	CONSTRAINT "uploads_status_ck" CHECK (status IN ('pending', 'attached', 'expired')),
	CONSTRAINT "uploads_scope_ck" CHECK ((form_id IS NOT NULL AND uploader_user_id IS NULL AND claim_hash IS NOT NULL) OR
    (form_id IS NULL AND uploader_user_id IS NOT NULL AND claim_hash IS NULL))
);
--> statement-breakpoint
CREATE TABLE "user_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "user_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"provider_id" text NOT NULL,
	"account_id" text NOT NULL,
	"password" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_accounts_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "user_accounts_provider_account_key" UNIQUE("provider_id","account_id"),
	CONSTRAINT "user_accounts_provider_ck" CHECK (provider_id = 'credential')
);
--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "user_sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"token" text NOT NULL,
	"user_id" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reauth_at" timestamp with time zone,
	CONSTRAINT "user_sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT true NOT NULL,
	"image" text,
	"name" text NOT NULL,
	"is_service_account" boolean DEFAULT false NOT NULL,
	"role" text NOT NULL,
	"customer_id" bigint,
	"all_customers" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"password_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "users_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "users_email_ck" CHECK (char_length(email) BETWEEN 3 AND 254),
	CONSTRAINT "users_name_ck" CHECK (char_length(name) BETWEEN 1 AND 50),
	CONSTRAINT "users_role_ck" CHECK (role IN ('admin', 'agent', 'member', 'customer_admin', 'customer')),
	CONSTRAINT "users_status_ck" CHECK (status IN ('active', 'inactive')),
	CONSTRAINT "users_customer_role_ck" CHECK ((role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)),
	CONSTRAINT "users_all_customers_ck" CHECK (NOT all_customers OR role = 'agent'),
	CONSTRAINT "users_service_ck" CHECK (is_service_account = (email LIKE 'svc-%@service.invalid')),
	CONSTRAINT "users_service_role_ck" CHECK (NOT is_service_account OR role <> 'admin')
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "webhook_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"installation_id" bigint,
	"repo_id" bigint,
	"subject" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_delivery_id_unique" UNIQUE("delivery_id"),
	CONSTRAINT "webhook_deliveries_status_ck" CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
	CONSTRAINT "webhook_deliveries_id_ck" CHECK (char_length(delivery_id) BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "widgets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "widgets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_key" text DEFAULT ('pk_' || gen_random_uuid()::text) NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"form_id" bigint NOT NULL,
	"allowed_origins" text[] DEFAULT '{}' NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "widgets_public_key_unique" UNIQUE("public_key"),
	CONSTRAINT "widgets_project_id_unique" UNIQUE("project_id"),
	CONSTRAINT "widgets_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "widgets_version_ck" CHECK (version >= 1),
	CONSTRAINT "widgets_active_origins_ck" CHECK (NOT is_active OR cardinality(allowed_origins) > 0),
	CONSTRAINT "widgets_origins_null_ck" CHECK (array_position(allowed_origins, NULL) IS NULL)
);
--> statement-breakpoint
CREATE TABLE "work_channel_mentions" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "work_channel_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "work_channel_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channel_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"parent_id" bigint,
	"author_id" bigint,
	"ticket_id" bigint,
	"event" text,
	"source_path" text,
	"dedupe_key" text,
	"body" text NOT NULL,
	"pinned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channel_messages_channel_id_key" UNIQUE("channel_id","id"),
	CONSTRAINT "work_channel_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 4000),
	CONSTRAINT "work_channel_messages_origin_ck" CHECK ((event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL))
);
--> statement-breakpoint
CREATE TABLE "work_channel_receipts" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"read_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "work_channel_receipts_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "work_channel_subscriptions" (
	"channel_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"events" text[] NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_subscriptions_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id"),
	CONSTRAINT "work_channel_subscriptions_mode_ck" CHECK (mode IN ('all', 'mentions', 'selected', 'muted')),
	CONSTRAINT "work_channel_subscriptions_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[])
);
--> statement-breakpoint
CREATE TABLE "work_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"events" text[] NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "work_channels_scope_ck" CHECK (num_nonnulls(team_id, project_id) <= 1),
	CONSTRAINT "work_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60 AND char_length(description) <= 400),
	CONSTRAINT "work_channels_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[])
);
--> statement-breakpoint
CREATE TABLE "worker_heartbeats" (
	"worker_id" text PRIMARY KEY NOT NULL,
	"build_id" text NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_customer_access" ADD CONSTRAINT "agent_customer_access_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_customer_access" ADD CONSTRAINT "agent_customer_access_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_customer_access" ADD CONSTRAINT "agent_customer_access_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_subtype_id_service_subtypes_id_fk" FOREIGN KEY ("subtype_id") REFERENCES "public"."service_subtypes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_assignee_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","assignee_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_upload_id_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_calendars" ADD CONSTRAINT "business_calendars_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_holidays" ADD CONSTRAINT "calendar_holidays_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_organization_id_channel_id_notification_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."notification_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_scope_confirmed_by_users_id_fk" FOREIGN KEY ("scope_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_record_id_deployment_records_id_fk" FOREIGN KEY ("release_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_set_by_users_id_fk" FOREIGN KEY ("release_set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_qa_result_id_qa_results_id_fk" FOREIGN KEY ("qa_result_id") REFERENCES "public"."qa_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_rolled_back_by_id_deployment_records_id_fk" FOREIGN KEY ("rolled_back_by_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_conversations" ADD CONSTRAINT "direct_conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_conversation_id_author_id_direct_participants_conversation_id_user_id_fk" FOREIGN KEY ("conversation_id","author_id") REFERENCES "public"."direct_participants"("conversation_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_conversation_id_direct_conversations_organization_id_id_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "public"."direct_conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_conversation_id_last_read_message_id_direct_messages_conversation_id_id_fk" FOREIGN KEY ("conversation_id","last_read_message_id") REFERENCES "public"."direct_messages"("conversation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_installation_ref_github_installations_id_fk" FOREIGN KEY ("installation_ref") REFERENCES "public"."github_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_message_id_ticket_messages_id_fk" FOREIGN KEY ("ticket_message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_accepted_user_id_users_id_fk" FOREIGN KEY ("accepted_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_article_id_knowledge_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."knowledge_articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_invitation_id_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_password_reset_id_password_resets_id_fk" FOREIGN KEY ("password_reset_id") REFERENCES "public"."password_resets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_alert_id_monitoring_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."monitoring_alerts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_rule_id_ops_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."ops_automation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_automation_runs" ADD CONSTRAINT "project_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_items" ADD CONSTRAINT "project_items_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_project_repository_id_project_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","project_repository_id") REFERENCES "public"."project_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_excluded_by_users_id_fk" FOREIGN KEY ("excluded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_plan_id_repository_id_repository_release_plans_id_repository_id_fk" FOREIGN KEY ("plan_id","repository_id") REFERENCES "public"."repository_release_plans"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_deployment_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_owner_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","owner_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_draft_id_reply_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."reply_drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_subtypes" ADD CONSTRAINT "service_subtypes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_team_id_teams_id_fk" FOREIGN KEY ("escalation_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_user_id_users_id_fk" FOREIGN KEY ("escalation_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_confirmations" ADD CONSTRAINT "stage_confirmations_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_confirmations" ADD CONSTRAINT "stage_confirmations_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_ticket_id_tickets_organization_id_id_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "public"."tickets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_widget_id_widgets_organization_id_id_fk" FOREIGN KEY ("organization_id","widget_id") REFERENCES "public"."widgets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_form_id_request_forms_organization_id_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."request_forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_cycle_id_cycles_project_id_id_fk" FOREIGN KEY ("project_id","cycle_id") REFERENCES "public"."cycles"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_predecessor_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","predecessor_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_parent_ticket_id_tickets_project_id_id_fk" FOREIGN KEY ("project_id","parent_ticket_id") REFERENCES "public"."tickets"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_counters" ADD CONSTRAINT "ticket_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_policy_id_sla_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_primary_ticket_id_tickets_id_fk" FOREIGN KEY ("primary_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_target_ticket_id_tickets_id_fk" FOREIGN KEY ("target_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_assignee_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","assignee_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_cycle_id_cycles_project_id_id_fk" FOREIGN KEY ("project_id","cycle_id") REFERENCES "public"."cycles"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_task_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_form_id_request_forms_organization_id_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."request_forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_subtype_id_service_subtypes_organization_id_id_fk" FOREIGN KEY ("organization_id","subtype_id") REFERENCES "public"."service_subtypes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_requester_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","requester_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_run_id_triage_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_before_team_id_teams_id_fk" FOREIGN KEY ("before_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_after_team_id_teams_id_fk" FOREIGN KEY ("after_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_recommended_team_id_teams_id_fk" FOREIGN KEY ("recommended_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_form_id_request_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."request_forms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_uploader_user_id_users_id_fk" FOREIGN KEY ("uploader_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_accounts" ADD CONSTRAINT "user_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "widgets" ADD CONSTRAINT "widgets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "widgets" ADD CONSTRAINT "widgets_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "widgets" ADD CONSTRAINT "widgets_organization_id_customer_id_form_id_request_forms_organization_id_customer_id_id_fk" FOREIGN KEY ("organization_id","customer_id","form_id") REFERENCES "public"."request_forms"("organization_id","customer_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_channel_id_work_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."work_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_author_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","author_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_channel_id_parent_id_work_channel_messages_channel_id_id_fk" FOREIGN KEY ("channel_id","parent_id") REFERENCES "public"."work_channel_messages"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_ticket_id_tickets_organization_id_id_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "public"."tickets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_channel_id_work_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."work_channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_customer_access_customer_idx" ON "agent_customer_access" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "api_tokens_user_idx" ON "api_tokens" USING btree ("user_id") WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_pending_key" ON "approval_requests" USING btree ("ticket_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "approval_requests_ticket_idx" ON "approval_requests" USING btree ("ticket_id","requested_at");--> statement-breakpoint
CREATE INDEX "attachments_ticket_idx" ON "attachments" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "attachments_message_idx" ON "attachments" USING btree ("message_id") WHERE message_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_logs_org_time_idx" ON "audit_logs" USING btree ("organization_id","occurred_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_logs_target_idx" ON "audit_logs" USING btree ("target_type","target_id","occurred_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "auth_verifications_identifier_idx" ON "auth_verifications" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "change_set_refs_ticket_idx" ON "change_set_refs" USING btree ("ticket_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_deliveries_dedupe_key" ON "channel_deliveries" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "channel_deliveries_channel_idx" ON "channel_deliveries" USING btree ("channel_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "channel_deliveries_failed_idx" ON "channel_deliveries" USING btree ("organization_id","created_at") WHERE status = 'failed';--> statement-breakpoint
CREATE INDEX "cycle_releases_record_idx" ON "cycle_releases" USING btree ("deployment_record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cycles_open_key" ON "cycles" USING btree ("project_id") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "deploy_verifications_ticket_idx" ON "deploy_verifications" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "deployment_records_repo_time_idx" ON "deployment_records" USING btree ("repository_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "deployment_ticket_links_ticket_idx" ON "deployment_ticket_links" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "direct_participants_user_idx" ON "direct_participants" USING btree ("user_id","conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_installations_active_key" ON "github_installations" USING btree ("organization_id") WHERE status <> 'removed';--> statement-breakpoint
CREATE UNIQUE INDEX "github_transfers_active_key" ON "github_transfers" USING btree ("ticket_id","repository_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX "github_transfers_issue_key" ON "github_transfers" USING btree ("repository_id","issue_number") WHERE status = 'linked';--> statement-breakpoint
CREATE INDEX "github_transfers_ticket_idx" ON "github_transfers" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "inbound_mails_status_idx" ON "inbound_mails" USING btree ("status","received_at");--> statement-breakpoint
CREATE INDEX "inbound_mails_from_idx" ON "inbound_mails" USING btree ("mailbox_id","from_email","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_open_email_key" ON "invitations" USING btree (lower("email")) WHERE accepted_at IS NULL AND revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "knowledge_articles_org_updated_idx" ON "knowledge_articles" USING btree ("organization_id","updated_at");--> statement-breakpoint
CREATE INDEX "knowledge_links_article_idx" ON "knowledge_links" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "mail_deliveries_status_idx" ON "mail_deliveries" USING btree ("status","created_at") WHERE status <> 'sent';--> statement-breakpoint
CREATE INDEX "mailboxes_org_idx" ON "mailboxes" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "message_mentions_user_idx" ON "message_mentions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "monitoring_alerts_key_idx" ON "monitoring_alerts" USING btree ("source_id","alert_key","service","environment");--> statement-breakpoint
CREATE INDEX "monitoring_events_source_idx" ON "monitoring_events" USING btree ("source_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channels_name_key" ON "notification_channels" USING btree ("organization_id",lower(name)) WHERE archived_at IS NULL;--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE read_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ola_spans_open_key" ON "ola_spans" USING btree ("ticket_id") WHERE ended_at IS NULL;--> statement-breakpoint
CREATE INDEX "ola_spans_ticket_idx" ON "ola_spans" USING btree ("ticket_id","started_at");--> statement-breakpoint
CREATE INDEX "ops_automation_rules_org_idx" ON "ops_automation_rules" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "ops_automation_runs_rule_time_idx" ON "ops_automation_runs" USING btree ("rule_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "password_resets_open_user_key" ON "password_resets" USING btree ("user_id") WHERE used_at IS NULL AND revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "problem_tasks_task_idx" ON "problem_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "problem_tickets_ticket_idx" ON "problem_tickets" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "problems_org_updated_idx" ON "problems" USING btree ("organization_id","updated_at");--> statement-breakpoint
CREATE INDEX "project_members_user_idx" ON "project_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_active_key" ON "project_repositories" USING btree ("project_id","repository_id") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_label_key" ON "project_repositories" USING btree ("project_id",lower(label)) WHERE removed_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_default_key" ON "project_repositories" USING btree ("project_id") WHERE is_default AND removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "project_repositories_repo_idx" ON "project_repositories" USING btree ("repository_id") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "project_repository_owners_user_idx" ON "project_repository_owners" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "qa_results_ticket_idx" ON "qa_results" USING btree ("ticket_id","recorded_at");--> statement-breakpoint
CREATE INDEX "rate_limit_buckets_window_idx" ON "rate_limit_buckets" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "release_plan_deployments_record_idx" ON "release_plan_deployments" USING btree ("deployment_id");--> statement-breakpoint
CREATE INDEX "reply_drafts_pending_idx" ON "reply_drafts" USING btree ("ticket_id") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "reply_templates_shared_name_key" ON "reply_templates" USING btree ("organization_id",lower(name)) WHERE scope = 'shared' AND archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reply_templates_personal_name_key" ON "reply_templates" USING btree ("owner_user_id",lower(name)) WHERE scope = 'personal' AND archived_at IS NULL;--> statement-breakpoint
CREATE INDEX "reply_templates_org_idx" ON "reply_templates" USING btree ("organization_id") WHERE archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_release_plans_group_key" ON "repository_release_plans" USING btree ("project_id","group_name","repository_id","environment") WHERE group_name IS NOT NULL;--> statement-breakpoint
CREATE INDEX "repository_release_plans_created_idx" ON "repository_release_plans" USING btree ("project_id","repository_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "security_events_time_idx" ON "security_events" USING btree ("occurred_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "security_events_token_idx" ON "security_events" USING btree ("api_token_id","occurred_at" DESC NULLS FIRST) WHERE api_token_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_scope_key" ON "sla_policies" USING btree ("organization_id",coalesce("customer_id", 0)) WHERE is_active;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_form_key" ON "submissions" USING btree ("form_id","idempotency_key") WHERE form_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_user_key" ON "submissions" USING btree ("user_id","idempotency_key") WHERE user_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_widget_key" ON "submissions" USING btree ("widget_id","idempotency_key") WHERE widget_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "task_issue_links_active_key" ON "task_issue_links" USING btree ("task_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX "task_issue_links_issue_key" ON "task_issue_links" USING btree ("repository_id","issue_number") WHERE status = 'linked';--> statement-breakpoint
CREATE INDEX "tasks_parent_ticket_idx" ON "tasks" USING btree ("parent_ticket_id") WHERE parent_ticket_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tasks_project_idx" ON "tasks" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "team_members_user_idx" ON "team_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ticket_deadlines_open_idx" ON "ticket_deadlines" USING btree ("due_at") WHERE met_at IS NULL AND paused_at IS NULL;--> statement-breakpoint
CREATE INDEX "ticket_dispositions_ticket_idx" ON "ticket_dispositions" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" USING btree ("ticket_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "ticket_messages_ticket_idx" ON "ticket_messages" USING btree ("ticket_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ticket_participants_user_idx" ON "ticket_participants" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_participants_requester_key" ON "ticket_participants" USING btree ("ticket_id") WHERE role = 'requester';--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_relations_pair_key" ON "ticket_relations" USING btree (least(ticket_id, target_ticket_id),greatest(ticket_id, target_ticket_id));--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_relations_primary_key" ON "ticket_relations" USING btree ("ticket_id") WHERE kind = 'duplicate';--> statement-breakpoint
CREATE INDEX "ticket_relations_target_idx" ON "ticket_relations" USING btree ("target_ticket_id");--> statement-breakpoint
CREATE INDEX "ticket_release_updates_published_idx" ON "ticket_release_updates" USING btree ("ticket_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_views_personal_key" ON "ticket_views" USING btree ("owner_user_id","name") WHERE team_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_views_team_key" ON "ticket_views" USING btree ("team_id","name") WHERE team_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ticket_views_org_idx" ON "ticket_views" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "tickets_assignee_idx" ON "tickets" USING btree ("assignee_user_id") WHERE assignee_user_id IS NOT NULL AND status NOT IN ('resolved', 'closed');--> statement-breakpoint
CREATE INDEX "tickets_open_idx" ON "tickets" USING btree ("organization_id","created_at") WHERE status NOT IN ('resolved', 'closed');--> statement-breakpoint
CREATE INDEX "tickets_intake_pending_idx" ON "tickets" USING btree ("organization_id","created_at") WHERE intake_reviewed_at IS NULL AND status NOT IN ('resolved', 'closed');--> statement-breakpoint
CREATE INDEX "tickets_waiting_idx" ON "tickets" USING btree ("waiting_since") WHERE status = 'waiting_for_requester';--> statement-breakpoint
CREATE INDEX "tickets_created_idx" ON "tickets" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "tickets_resolved_idx" ON "tickets" USING btree ("organization_id","resolved_at") WHERE resolved_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_requester_idx" ON "tickets" USING btree ("requester_user_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE requester_user_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_customer_idx" ON "tickets" USING btree ("customer_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE customer_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_org_updated_idx" ON "tickets" USING btree ("organization_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "tickets_project_idx" ON "tickets" USING btree ("project_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE project_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "time_entries_ticket_idx" ON "time_entries" USING btree ("ticket_id","work_date");--> statement-breakpoint
CREATE INDEX "triage_decisions_ticket_idx" ON "triage_decisions" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "triage_runs_created_idx" ON "triage_runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "uploads_expiry_idx" ON "uploads" USING btree ("expires_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "user_sessions_user_idx" ON "user_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "users_customer_idx" ON "users" USING btree ("customer_id") WHERE customer_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_received_idx" ON "webhook_deliveries" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "work_channel_mentions_user_idx" ON "work_channel_mentions" USING btree ("user_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_channel_messages_dedupe_key" ON "work_channel_messages" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "work_channel_messages_thread_idx" ON "work_channel_messages" USING btree ("channel_id","parent_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_channels_name_key" ON "work_channels" USING btree ("organization_id",lower("name")) WHERE archived_at IS NULL;
--> statement-breakpoint
-- 변경 이력과 티켓 이력은 고치거나 지울 수 없다
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 는 추가만 할 수 있습니다', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER ticket_events_append_only BEFORE UPDATE OR DELETE ON ticket_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
-- 앱 계정이 지울 수 있는 테이블: 세션·임시 인증값(끝내면 지운다), 집계와 90일 보관 기록
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON user_sessions, auth_verifications, login_throttles,
      rate_limit_buckets, security_events, team_members, agent_customer_access TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_participants, project_members, assignment_rules TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON github_setup_states, webhook_deliveries, transfer_previews TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON calendar_holidays TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON github_accounts TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON problem_tickets, problem_tasks, knowledge_links TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_views, assignment_rules TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_relations, resolution_policies, ola_policies, approval_policies TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON cycle_releases, project_repository_owners TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON channel_deliveries TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT ON project_automation_runs, ticket_satisfaction TO unknot_app;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, DELETE ON customer_projects TO unknot_app;
  END IF;
END $$;
