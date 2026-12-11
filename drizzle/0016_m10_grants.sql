-- M10: 저장 보기는 지울 수 있고, 유형별 기본 팀 규칙은 설정에서 지운다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_views, assignment_rules TO unknot_app;
  END IF;
END $$;
