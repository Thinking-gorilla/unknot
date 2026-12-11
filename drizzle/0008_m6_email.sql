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
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";--> statement-breakpoint
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";--> statement-breakpoint
ALTER TABLE "ticket_messages" DROP CONSTRAINT "ticket_messages_via_ck";--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "reply_token_hash" text;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_message_id_ticket_messages_id_fk" FOREIGN KEY ("ticket_message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_mails_status_idx" ON "inbound_mails" USING btree ("status","received_at");--> statement-breakpoint
CREATE INDEX "inbound_mails_from_idx" ON "inbound_mails" USING btree ("mailbox_id","from_email","received_at");--> statement-breakpoint
CREATE INDEX "mailboxes_org_idx" ON "mailboxes" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_reply_token_key" UNIQUE("reply_token_hash");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail'));--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received'));--> statement-breakpoint
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_via_ck" CHECK (via IN ('web', 'api', 'mcp', 'system', 'email'));