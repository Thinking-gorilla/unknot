CREATE TABLE "request_type_settings" (
	"organization_id" bigint NOT NULL,
	"ticket_type" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"required_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_type_settings_organization_id_ticket_type_pk" PRIMARY KEY("organization_id","ticket_type"),
	CONSTRAINT "request_type_settings_type_ck" CHECK (ticket_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "request_type_settings_visibility_ck" CHECK (visibility IN ('public', 'portal', 'staff')),
	CONSTRAINT "request_type_settings_required_ck" CHECK (jsonb_typeof(required_fields) = 'array')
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
ALTER TABLE "organizations" ADD COLUMN "request_config_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_views_personal_key" ON "ticket_views" USING btree ("owner_user_id","name") WHERE team_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_views_team_key" ON "ticket_views" USING btree ("team_id","name") WHERE team_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ticket_views_org_idx" ON "ticket_views" USING btree ("organization_id");