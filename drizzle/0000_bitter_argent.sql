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
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget')),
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
CREATE TABLE "customers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"ai_triage_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "customers_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "customers_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "customers_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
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
	"detail" jsonb,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "mail_deliveries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "mail_deliveries_kind_ck" CHECK (kind IN ('invitation', 'password_reset', 'admin_notice')),
	CONSTRAINT "mail_deliveries_email_ck" CHECK (char_length(to_email) BETWEEN 3 AND 254),
	CONSTRAINT "mail_deliveries_status_ck" CHECK (status IN ('queued', 'sent', 'failed')),
	CONSTRAINT "mail_deliveries_attempts_ck" CHECK (attempts >= 0),
	CONSTRAINT "mail_deliveries_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "mail_deliveries_target_ck" CHECK ((kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL) OR
    (kind = 'admin_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND detail IS NOT NULL)),
	CONSTRAINT "mail_deliveries_sent_ck" CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "organizations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "organizations_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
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
CREATE TABLE "projects" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "projects_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "projects_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "projects_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "projects_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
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
CREATE TABLE "ticket_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"is_public" boolean NOT NULL,
	"actor_user_id" bigint,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created'))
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "tickets_org_number_key" UNIQUE("organization_id","number"),
	CONSTRAINT "tickets_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "tickets_number_ck" CHECK (number >= 1),
	CONSTRAINT "tickets_channel_values_ck" CHECK (channel IN ('portal', 'public_form', 'widget', 'email', 'api')),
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
    (channel = 'email'       AND requester_contact IN ('account', 'email')))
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
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_upload_id_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_accepted_user_id_users_id_fk" FOREIGN KEY ("accepted_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_invitation_id_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_password_reset_id_password_resets_id_fk" FOREIGN KEY ("password_reset_id") REFERENCES "public"."password_resets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_forms" ADD CONSTRAINT "request_forms_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_subtypes" ADD CONSTRAINT "service_subtypes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_ticket_id_tickets_organization_id_id_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "public"."tickets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_widget_id_widgets_organization_id_id_fk" FOREIGN KEY ("organization_id","widget_id") REFERENCES "public"."widgets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_form_id_request_forms_organization_id_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."request_forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_counters" ADD CONSTRAINT "ticket_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_form_id_request_forms_organization_id_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."request_forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_subtype_id_service_subtypes_organization_id_id_fk" FOREIGN KEY ("organization_id","subtype_id") REFERENCES "public"."service_subtypes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_requester_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","requester_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
CREATE INDEX "agent_customer_access_customer_idx" ON "agent_customer_access" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "api_tokens_user_idx" ON "api_tokens" USING btree ("user_id") WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "attachments_ticket_idx" ON "attachments" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "audit_logs_org_time_idx" ON "audit_logs" USING btree ("organization_id","occurred_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_logs_target_idx" ON "audit_logs" USING btree ("target_type","target_id","occurred_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "auth_verifications_identifier_idx" ON "auth_verifications" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_open_email_key" ON "invitations" USING btree (lower("email")) WHERE accepted_at IS NULL AND revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "mail_deliveries_status_idx" ON "mail_deliveries" USING btree ("status","created_at") WHERE status <> 'sent';--> statement-breakpoint
CREATE UNIQUE INDEX "password_resets_open_user_key" ON "password_resets" USING btree ("user_id") WHERE used_at IS NULL AND revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "rate_limit_buckets_window_idx" ON "rate_limit_buckets" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "security_events_time_idx" ON "security_events" USING btree ("occurred_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "security_events_token_idx" ON "security_events" USING btree ("api_token_id","occurred_at" DESC NULLS FIRST) WHERE api_token_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_form_key" ON "submissions" USING btree ("form_id","idempotency_key") WHERE form_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_user_key" ON "submissions" USING btree ("user_id","idempotency_key") WHERE user_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_widget_key" ON "submissions" USING btree ("widget_id","idempotency_key") WHERE widget_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_members_user_idx" ON "team_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" USING btree ("ticket_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX "ticket_participants_user_idx" ON "ticket_participants" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_participants_requester_key" ON "ticket_participants" USING btree ("ticket_id") WHERE role = 'requester';--> statement-breakpoint
CREATE INDEX "tickets_requester_idx" ON "tickets" USING btree ("requester_user_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE requester_user_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_customer_idx" ON "tickets" USING btree ("customer_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE customer_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_org_updated_idx" ON "tickets" USING btree ("organization_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "tickets_project_idx" ON "tickets" USING btree ("project_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE project_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "uploads_expiry_idx" ON "uploads" USING btree ("expires_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "user_sessions_user_idx" ON "user_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "users_customer_idx" ON "users" USING btree ("customer_id") WHERE customer_id IS NOT NULL;