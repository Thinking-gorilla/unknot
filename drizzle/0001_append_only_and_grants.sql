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
