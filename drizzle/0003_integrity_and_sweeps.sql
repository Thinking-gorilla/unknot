-- 유일 인덱스를 만들기 전에, 같은 조직에 같은 이름으로 이미 겹쳐 있는 활성 프로젝트는 뒤에 만든 쪽 이름에 표시를 붙인다(먼저 만든 쪽은 그대로 둔다).
UPDATE "projects" p
SET "name" = left(p."name", 70) || ' (중복 ' || p."id" || ')'
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "organization_id", "name" ORDER BY "id") AS rn
  FROM "projects" WHERE "is_active"
) d
WHERE d."id" = p."id" AND d.rn > 1;
--> statement-breakpoint
-- 정의에 없는 실행 상태가 남아 있으면 실패로 닫는다(상태 CHECK 를 걸기 전).
UPDATE "agent_jobs" SET "state" = 'failed' WHERE "state" NOT IN ('queued', 'running', 'stopping', 'success', 'failed', 'cancelled');
--> statement-breakpoint
ALTER TABLE "mail_deliveries" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "github_transfers_in_progress_idx" ON "github_transfers" USING btree ("last_attempt_at") WHERE status = 'in_progress';--> statement-breakpoint
CREATE UNIQUE INDEX "projects_org_name_key" ON "projects" USING btree ("organization_id","name") WHERE is_active;--> statement-breakpoint
CREATE INDEX "task_issue_links_in_progress_idx" ON "task_issue_links" USING btree ("last_attempt_at") WHERE status = 'in_progress';--> statement-breakpoint
CREATE INDEX "tickets_resolved_sweep_idx" ON "tickets" USING btree ("resolved_at") WHERE status = 'resolved';--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_state_ck" CHECK (state IN ('queued', 'running', 'stopping', 'success', 'failed', 'cancelled'));
