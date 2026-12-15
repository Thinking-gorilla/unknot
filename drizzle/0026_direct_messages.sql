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
ALTER TABLE "direct_conversations" ADD CONSTRAINT "direct_conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_conversation_id_author_id_direct_participants_conversation_id_user_id_fk" FOREIGN KEY ("conversation_id","author_id") REFERENCES "public"."direct_participants"("conversation_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_conversation_id_direct_conversations_organization_id_id_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "public"."direct_conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_conversation_id_last_read_message_id_direct_messages_conversation_id_id_fk" FOREIGN KEY ("conversation_id","last_read_message_id") REFERENCES "public"."direct_messages"("conversation_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "direct_participants_user_idx" ON "direct_participants" USING btree ("user_id","conversation_id");