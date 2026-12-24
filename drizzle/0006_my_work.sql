CREATE TABLE "jira_accounts" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"site" text NOT NULL,
	"email" text NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"token_sealed" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jira_accounts_account_key" UNIQUE("organization_id","account_id")
);
--> statement-breakpoint
ALTER TABLE "jira_accounts" ADD CONSTRAINT "jira_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jira_accounts" ADD CONSTRAINT "jira_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON jira_accounts TO unknot_app;
  END IF;
END $$;
