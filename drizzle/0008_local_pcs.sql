CREATE TABLE "local_pcs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "local_pcs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" bigint NOT NULL,
	"token_id" bigint NOT NULL,
	"info" jsonb NOT NULL,
	"request" jsonb,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_pcs_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "local_pcs" ADD CONSTRAINT "local_pcs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_pcs" ADD CONSTRAINT "local_pcs_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "local_pcs_user_idx" ON "local_pcs" USING btree ("user_id","seen_at");--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON local_pcs TO unknot_app;
    GRANT USAGE, SELECT ON SEQUENCE local_pcs_id_seq TO unknot_app;
  END IF;
END $$;
